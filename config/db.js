const mongoose = require('mongoose');

let transactionsConnection;
const transactionModels = new Set();

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('MongoDB Connected...');
    if (!process.env.MONGODB2_URI) {
      throw new Error('MONGODB2_URI is required; refusing to start without the transaction cluster');
    }
    transactionsConnection = mongoose.createConnection(process.env.MONGODB2_URI);
    await transactionsConnection.asPromise();
    for (const register of transactionModels) register(transactionsConnection);
    console.log('MongoDB transaction cluster connected...');
  } catch (err) {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  }
};

connectDB.getTransactionsConnection = () => {
  if (!transactionsConnection || transactionsConnection.readyState !== 1) {
    throw new Error('Transaction MongoDB cluster is not connected');
  }
  return transactionsConnection;
};
connectDB.registerTransactionModel = (register) => {
  transactionModels.add(register);
  if (transactionsConnection) register(transactionsConnection);
};

module.exports = connectDB;
