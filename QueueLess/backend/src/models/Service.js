const mongoose = require('mongoose');

const serviceSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
      unique: true,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: '',
    },
    averageServiceTime: {
      type: Number,
      required: true,
      min: 0.1,
      validate: Number.isFinite,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    queueRevision: {
      type: Number,
      default: 0,
      min: 0,
      select: false,
    },
  },
  { timestamps: true },
);

module.exports = mongoose.models.Service || mongoose.model('Service', serviceSchema);
