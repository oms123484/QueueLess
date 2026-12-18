const mongoose = require('mongoose');
const { isValidBusinessDate } = require('../config/businessDate');

const TOKEN_STATUSES = Object.freeze([
  'WAITING',
  'CALLED',
  'SERVING',
  'COMPLETED',
  'SKIPPED',
  'EXPIRED',
]);

const recoverySchema = new mongoose.Schema(
  {
    by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    at: {
      type: Date,
      required: true,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
  },
  { _id: false },
);

const tokenSchema = new mongoose.Schema(
  {
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    service: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Service',
      required: true,
    },
    counter: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Counter',
      default: null,
    },
    businessDate: {
      type: String,
      required: true,
      validate: {
        validator: isValidBusinessDate,
        message: 'Business date must be a valid YYYY-MM-DD date.',
      },
    },
    number: {
      type: Number,
      required: true,
      min: 1,
      validate: Number.isInteger,
    },
    status: {
      type: String,
      enum: TOKEN_STATUSES,
      default: 'WAITING',
      required: true,
    },
    calledAt: Date,
    servingAt: Date,
    completedAt: Date,
    skippedAt: Date,
    expiredAt: Date,
    recovery: {
      type: recoverySchema,
      default: undefined,
    },
  },
  { timestamps: true },
);

tokenSchema.index(
  { service: 1, businessDate: 1, number: 1 },
  { unique: true },
);
tokenSchema.index(
  { customer: 1, service: 1, businessDate: 1 },
  { unique: true },
);
tokenSchema.index({
  service: 1,
  businessDate: 1,
  status: 1,
  number: 1,
  _id: 1,
});

tokenSchema.statics.statuses = TOKEN_STATUSES;

module.exports = mongoose.models.Token || mongoose.model('Token', tokenSchema);
