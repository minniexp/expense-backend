const express = require('express');
const router = express.Router();
const returnController = require('../controllers/returnController');

// Create a new return
router.post('/', returnController.createReturn);

// Create or reuse the twelve monthly return documents for 2027.
router.post('/create-monthly-2027', returnController.createMonthlyReturns2027);

// Get all returns
router.get('/', returnController.getAllReturns);

// Update a return by id
router.put('/:id', returnController.updateReturn);

// Delete a return by id
router.delete('/:id', returnController.deleteReturn);

// Get a return by id
router.get('/:id', returnController.getReturnById);

// Flip the payback confirmation flags without resending the whole document.
router.patch('/:id/confirmation', returnController.setReturnConfirmation);

// Add this route to your existing returns routes
router.post('/migrate-transaction-ids', returnController.migrateReturnTransactionIds);

module.exports = router;
