const app = require('./app');
const http = require('node:http');
const { attachQueueEvents } = require('./sockets/queueEvents');
const { getJwtSecret } = require('./config/jwt');
const { connectDB } = require('./config/db');

async function startServer() {
  try {
    await connectDB();
  } catch {
    console.error(
      'QueueLess API could not connect to MongoDB. Check MONGO_URI and database availability.',
    );
    process.exitCode = 1;
    return;
  }

  try {
    getJwtSecret();
    // Ensure unique queue and account indexes exist before accepting writes.
    await Promise.all(['User', 'Service', 'Counter', 'Token', 'TokenSequence'].map(name =>
      require('./models/' + name).init()));
  } catch {
    console.error('QueueLess API could not initialize indexes or JWT configuration.');
    await require('mongoose').disconnect();
    process.exitCode = 1;
    return;
  }
  const port = Number(process.env.PORT) || 5000;
  const server = http.createServer(app);
  attachQueueEvents(server, app);

  return server.listen(port, () => {
    console.log(`QueueLess API listening on port ${port}`);
  });
}

if (require.main === module) {
  require('dotenv').config();
  startServer();
}

module.exports = startServer;
