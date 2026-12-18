const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const file = path.resolve(__dirname, '../backend/.env');
if (fs.existsSync(file)) {
  console.log('backend/.env already exists. No values were overwritten.');
  process.exit(0);
}
const adminPassword = randomBytes(14).toString('hex');
const lines = [
  'PORT=5000',
  'MONGO_URI=mongodb://127.0.0.1:27017/queueless?replicaSet=rs0',
  'JWT_SECRET=' + randomBytes(48).toString('hex'),
  'JWT_EXPIRES_IN=8h',
  'CLIENT_ORIGINS=http://localhost:5173,http://localhost:4173',
  'BOOTSTRAP_ADMIN_NAME=QueueLess Admin',
  'BOOTSTRAP_ADMIN_EMAIL=admin@example.com',
  'BOOTSTRAP_ADMIN_PASSWORD=' + adminPassword,
];
fs.writeFileSync(file,lines.join('\n')+'\n',{flag:'wx',mode:0o600});
console.log('Created backend/.env. Edit MONGO_URI if using MongoDB Atlas.');
console.log('Initial admin email: admin@example.com');
console.log('Initial admin password: '+adminPassword);
console.log('Save your password privately. Next: npm run bootstrap:admin');
