const mongoose = require('mongoose');
const { hashPassword, verifyPassword } = require('../auth/password');

const ROLES = Object.freeze(['CUSTOMER', 'STAFF', 'ADMIN']);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    password: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ROLES,
      default: 'CUSTOMER',
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform(_doc, ret) {
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
  },
);

userSchema.pre('save', async function hashPasswordBeforeSave() {
  if (this.isModified('password')) {
    this.password = await hashPassword(this.password);
  }
});

userSchema.methods.verifyPassword = function comparePassword(candidate) {
  return verifyPassword(candidate, this.password);
};

userSchema.statics.roles = ROLES;

module.exports = mongoose.models.User || mongoose.model('User', userSchema);
