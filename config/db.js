const mongoose = require('mongoose');

let transactionsConnection;
const transactionModels = new Set();

const connectDB = async () => {
  try {
    await mongoose.connect(process.env.MONGODB_URI);
    console.log('MongoDB Connected...');
    if (process.env.MONGODB2_URI) {
      transactionsConnection = mongoose.createConnection(process.env.MONGODB2_URI);
      await transactionsConnection.asPromise();
      for (const register of transactionModels) register(transactionsConnection);
      console.log('MongoDB transaction cluster connected...');
    } else {
      console.warn('MONGODB2_URI is not set; transaction writes remain on the primary cluster.');
    }
  } catch (err) {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  }
};

connectDB.getTransactionsConnection = () => transactionsConnection || mongoose.connection;
connectDB.registerTransactionModel = (register) => {
  transactionModels.add(register);
  if (transactionsConnection) register(transactionsConnection);
};

module.exports = connectDB;
