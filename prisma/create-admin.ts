// Creates a user as an administrator, or promotes an existing account.
// Administrators are exempt from generation limits and the storage quota.
//
// Usage:
//   npm run create-admin -- admin@example.com 'a-strong-password-123' 'Admin Name'
//   ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin
//
// Self-contained (mirrors prisma/seed.ts): no imports from src/ so it runs
// under plain Node via tsx.
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

process.env.DATABASE_URL ??= 'file:./dev.db';

const prisma = new PrismaClient();

const [, , emailArg, passwordArg, nameArg] = process.argv;
const email = (process.env.ADMIN_EMAIL || emailArg || '').trim().toLowerCase();
const password = process.env.ADMIN_PASSWORD || passwordArg || '';
const name = (process.env.ADMIN_NAME || nameArg || 'Administrator').trim();

function fail(message: string): never {
  console.error(`create-admin: ${message}`);
  console.error('Usage: npm run create-admin -- <email> <password> [name]');
  console.error('   or:  ADMIN_EMAIL=... ADMIN_PASSWORD=... npm run create-admin');
  process.exit(1);
}

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Provide a valid email address.');
if (password.length < 10) fail('Password must be at least 10 characters.');
if (!/[a-zA-Z]/.test(password)) fail('Password must contain a letter.');
if (!/[0-9]/.test(password)) fail('Password must contain a number.');
if (!name) fail('Provide a display name.');

async function run(): Promise<void> {
  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await prisma.user.findUnique({ where: { email } });

  if (existing) {
    await prisma.user.update({
      where: { id: existing.id },
      data: { role: 'admin', passwordHash, name },
    });
    console.log(`Promoted existing account to administrator: ${email}`);
  } else {
    await prisma.user.create({ data: { email, passwordHash, name, role: 'admin' } });
    console.log(`Created administrator account: ${email}`);
  }

  console.log('Administrators are exempt from generation limits and the storage quota.');
  console.log(`Sign in at ${process.env.APP_URL || 'http://localhost:3000'} with ${email}.`);
}

run()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
