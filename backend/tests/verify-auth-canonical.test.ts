import { AuthService } from '../src/modules/auth/auth.service.js';
import { prisma } from '../src/config/database.js';
import { UnauthorizedError } from '../src/common/errors/app-error.js';

async function runAuthCanonicalTests() {
  console.log('🔒 ========================================================');
  console.log('🔒 CANONICAL AUTHENTICATION & ROLE VERIFICATION SUITE');
  console.log('🔒 ========================================================\n');

  let passed = 0;
  let total = 0;

  const testLogin = async (
    description: string,
    username: string,
    secret: string,
    expectedRole?: string,
    expectSuccess: boolean = true
  ) => {
    total++;
    process.stdout.write(`▶ [${total}] ${description}... `);
    try {
      const res = await AuthService.login({ username, password: secret });
      if (!expectSuccess) {
        throw new Error(`Expected login to fail, but succeeded with role: ${res.user.role}`);
      }
      if (expectedRole && res.user.role !== expectedRole) {
        throw new Error(`Expected role ${expectedRole}, got ${res.user.role}`);
      }
      if (!res.tokens?.accessToken) {
        throw new Error('Access token missing from response');
      }
      console.log(`✅ Passed (Role: ${res.user.role})`);
      passed++;
    } catch (err: any) {
      if (!expectSuccess) {
        if (err instanceof UnauthorizedError) {
          console.log(`✅ Passed (Correctly rejected: ${err.message})`);
          passed++;
        } else {
          console.log(`❌ Failed (Unexpected error: ${err.message})`);
        }
      } else {
        console.log(`❌ Failed: ${err.message}`);
      }
    }
  };

  // 1. Canonical Logins
  await testLogin('Admin login with canonical password', 'admin', 'Admin@123', 'ADMIN', true);
  await testLogin('Outlet login with canonical password', 'outlet', 'Outlet@123', 'OUTLET', true);
  await testLogin('Production login with canonical password', 'production', 'Production@123', 'PRODUCTION', true);

  // 2. Incorrect Password Rejections
  await testLogin('Admin login with incorrect password', 'admin', 'WrongPassword999', undefined, false);
  await testLogin('Outlet login with incorrect password', 'outlet', 'WrongPassword999', undefined, false);
  await testLogin('Production login with incorrect password', 'production', 'WrongPassword999', undefined, false);

  // 3. Strict Rejection of Old Variations (Confirms no NODE_ENV bypass)
  await testLogin('Admin rejection of old lowercase alias (strict bcrypt verify)', 'admin', 'admin123', undefined, false);
  await testLogin('Outlet rejection of old lowercase alias (strict bcrypt verify)', 'outlet', 'outlet123', undefined, false);
  await testLogin('Production rejection of old lowercase alias (strict bcrypt verify)', 'production', 'prod123', undefined, false);

  // 4. Role & Permissions Invariants
  total++;
  process.stdout.write(`▶ [${total}] Verifying role-based attributes and active status... `);
  const users = await prisma.user.findMany({
    where: { username: { in: ['admin', 'outlet', 'production'] } },
    select: { username: true, role: true, isActive: true, isMasterAdmin: true }
  });
  const adminUser = users.find(u => u.username === 'admin');
  const outletUser = users.find(u => u.username === 'outlet');
  const prodUser = users.find(u => u.username === 'production');

  if (adminUser?.role === 'ADMIN' && adminUser.isActive && adminUser.isMasterAdmin &&
      outletUser?.role === 'OUTLET' && outletUser.isActive && !outletUser.isMasterAdmin &&
      prodUser?.role === 'PRODUCTION' && prodUser.isActive && !prodUser.isMasterAdmin) {
    console.log('✅ Passed (Admin=ADMIN+Master, Outlet=OUTLET, Production=PRODUCTION)');
    passed++;
  } else {
    console.log('❌ Failed: User roles or attributes mismatch');
  }

  console.log(`\n📊 Summary: ${passed}/${total} checks passed.\n`);
  if (passed !== total) {
    process.exit(1);
  }
}

runAuthCanonicalTests()
  .catch(err => {
    console.error('Fatal test error:', err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
