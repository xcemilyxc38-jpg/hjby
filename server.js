const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// 1. 黄金交易品种配置（支持后台动态修改点差）
const goldMarket = {
  XAUUSDT: { id: 'XAUUSDT', symbol: 'XAU/USDT', name: '现货黄金', price: 2652.40, open: 2645.00, spread: 0.30, contractSize: 100, history: [2645, 2647, 2649, 2651, 2652.4] },
  XAUUSD:  { id: 'XAUUSD',  symbol: 'XAU/USD',  name: '伦敦金现', price: 2651.80, open: 2658.20, spread: 0.35, contractSize: 100, history: [2658, 2656, 2654, 2652, 2651.8] },
  PAXGUSDT:{ id: 'PAXGUSDT',symbol: 'PAXG/USDT',name: '黄金代币', price: 2655.00, open: 2650.00, spread: 0.50, contractSize: 1,   history: [2650, 2651, 2653, 2654, 2655.0] }
};

// 2. 内存数据库（生产环境需替换为 MySQL / PostgreSQL）
let users = [
  { uid: 10001, username: 'user_8899', balance: 10000.00, status: '正常', regTime: '2026-12-01 10:00' }
];
let orders = [];
let deposits = [
  { id: 'DEP1001', uid: 10001, amount: 5000, txHash: '0x98a7...3f21', status: '待审核', time: '2026-12-07 08:15' }
];
let orderCounter = 2001;
let depositCounter = 1002;

// 3. 实时行情驱动（此处为模拟跳动，可替换为真实 API 推送）
setInterval(() => {
  Object.values(goldMarket).forEach(item => {
    const change = (Math.random() - 0.5) * 1.2;
    item.price = Number((item.price + change).toFixed(2));
    item.history.push(item.price);
    if (item.history.length > 15) item.history.shift();
  });

  const payload = JSON.stringify({ type: 'MARKET', data: goldMarket });
  wss.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  });
}, 1000);

// ================= 用户前端 API =================

// 获取用户信息与订单
app.get('/api/user/info', (req, res) => {
  const user = users[0]; // 演示默认取第一个用户
  const userOrders = orders.filter(o => o.uid === user.uid);
  res.json({ user, orders: userOrders, market: goldMarket });
});

// 用户提交开仓下单
app.post('/api/user/order', (req, res) => {
  const { symbolId, side, lots } = req.body;
  const user = users[0];
  const asset = goldMarket[symbolId];
  if (!asset || lots <= 0) return res.status(400).json({ error: '无效参数' });

  const openPrice = side === 'BUY' ? Number((asset.price + asset.spread).toFixed(2)) : asset.price;
  const margin = (openPrice * asset.contractSize * lots) / 100; // 100倍杠杆

  if (user.balance < margin) return res.status(400).json({ error: '可用余额不足' });

  const newOrder = {
    id: orderCounter++,
    uid: user.uid,
    symbolId,
    symbol: asset.symbol,
    side,
    lots: Number(lots),
    openPrice,
    margin: Number(margin.toFixed(2)),
    status: '持仓中',
    openTime: new Date().toLocaleTimeString()
  };
  orders.unshift(newOrder);
  res.json({ message: '下单成功', order: newOrder });
});

// 用户平仓
app.post('/api/user/close', (req, res) => {
  const { orderId } = req.body;
  const order = orders.find(o => o.id === orderId && o.status === '持仓中');
  if (!order) return res.status(404).json({ error: '订单不存在' });

  const user = users.find(u => u.uid === order.uid);
  const asset = goldMarket[order.symbolId];
  const closePrice = order.side === 'BUY' ? asset.price : Number((asset.price + asset.spread).toFixed(2));
  const diff = order.side === 'BUY' ? (closePrice - order.openPrice) : (order.openPrice - closePrice);
  const pnl = Number((diff * asset.contractSize * order.lots).toFixed(2));

  user.balance = Number((user.balance + pnl).toFixed(2));
  order.closePrice = closePrice;
  order.pnl = pnl;
  order.status = '已平仓';
  order.closeTime = new Date().toLocaleTimeString();

  res.json({ message: '平仓成功', pnl, balance: user.balance });
});

// 用户提交充值申请
app.post('/api/user/deposit', (req, res) => {
  const { amount, txHash } = req.body;
  if (!amount || amount <= 0) return res.status(400).json({ error: '请输入正确金额' });

  const record = {
    id: 'DEP' + (depositCounter++),
    uid: users[0].uid,
    amount: Number(amount),
    txHash: txHash || '0x' + Math.random().toString(16).slice(2, 10),
    status: '待审核',
    time: new Date().toLocaleString()
  };
  deposits.unshift(record);
  res.json({ message: '充值申请已提交，等待后台审核', record });
});

// ================= 管理后台 Admin API =================

// 获取后台总览数据
app.get('/api/admin/dashboard', (req, res) => {
  res.json({ users, orders, deposits, market: goldMarket });
});

// 后台审核充值订单（通过 / 驳回）
app.post('/api/admin/deposit/audit', (req, res) => {
  const { id, action } = req.body; // action: 'APPROVE' 或 'REJECT'
  const dep = deposits.find(d => d.id === id);
  if (!dep || dep.status !== '待审核') return res.status(400).json({ error: '订单状态不可操作' });

  if (action === 'APPROVE') {
    dep.status = '已通过';
    const user = users.find(u => u.uid === dep.uid);
    if (user) user.balance = Number((user.balance + dep.amount).toFixed(2));
  } else {
    dep.status = '已驳回';
  }
  res.json({ message: '审核操作完成' });
});

// 后台手动调整用户余额（上分/下分）
app.post('/api/admin/user/balance', (req, res) => {
  const { uid, delta } = req.body;
  const user = users.find(u => u.uid === uid);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  user.balance = Number((user.balance + Number(delta)).toFixed(2));
  res.json({ message: '余额已更新', balance: user.balance });
});

// 后台调整品种点差
app.post('/api/admin/market/spread', (req, res) => {
  const { symbolId, spread } = req.body;
  if (goldMarket[symbolId]) {
    goldMarket[symbolId].spread = Number(spread);
  }
  res.json({ message: '点差配置已生效' });
});

const PORT = 3000;
server.listen(PORT, () => {
  console.log(`=========================================`);
  console.log(`用户前端地址: http://localhost:${PORT}`);
  console.log(`管理后台地址: http://localhost:${PORT}/admin.html`);
  console.log(`=========================================`);
});
