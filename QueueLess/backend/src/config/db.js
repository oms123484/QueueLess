const mongoose = require('mongoose');

async function connectDB() {
  const mongoUri = process.env.MONGO_URI;

  if (!mongoUri) {
    throw new Error('MONGO_URI is required to connect to MongoDB.');
  }

  try {
    await mongoose.connect(mongoUri);
  } catch {
    throw new Error(
      'Unable to connect to MongoDB. Verify MONGO_URI and database availability.',
    );
  }

  return mongoose.connection;
}

module.exports = { connectDB };
