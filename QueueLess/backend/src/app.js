const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const { allowedOrigins } = require('./sockets/queueEvents');
const usersRouter = require('./routes/users');
const authRouter = require('./routes/auth');
const serviceRouter = require('./routes/services');
const counterRouter = require('./routes/counters');
const queueRouter = require('./routes/queue');
const { handleApiError } = require('./middleware/errorHandler');

const app = express();

app.disable('x-powered-by');
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && allowedOrigins().includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.vary('Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '32kb' }));

app.get('/', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'queueless-api' });
});

app.use('/api/auth', authRouter);
app.use('/api/services', serviceRouter);
app.use('/api/counters', counterRouter);
app.use('/api/queue', queueRouter);
app.use('/api/users', usersRouter);
app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found.' }));

const frontendDist = path.resolve(__dirname, '../../frontend/dist');
app.use('/app', express.static(frontendDist));
app.get('/app', (req, res) => {
  if (fs.existsSync(path.join(frontendDist, 'index.html'))) {
    return res.sendFile(path.join(frontendDist, 'index.html'));
  }
  res.status(404).json({ error: 'Build the frontend first, or use the Vite development server.' });
});
app.use(handleApiError);

module.exports = app;
