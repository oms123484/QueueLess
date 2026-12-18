const mongoose = require('mongoose');
const { isValidBusinessDate } = require('../config/businessDate');

const tokenSequenceSchema = new mongoose.Schema(
  {
    service: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      required: true,
    },
    businessDate: {
      type: String,
      required: true,
      validate: {
        validator: isValidBusinessDate,
        message: 'Business date must be a valid YYYY-MM-DD date.',
      },
    },
    value: {
      type: Number,
      min: 0,
      default: 0,
      validate: Number.isInteger,
    },
  },
  { timestamps: true },
);

tokenSequenceSchema.index(
  { service: 1, businessDate: 1 },
  { unique: true },
);

module.exports =
  mongoose.models.TokenSequence ||
  mongoose.model('TokenSequence', tokenSequenceSchema);
