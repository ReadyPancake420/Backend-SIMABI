process.env.NODE_ENV = "test";
if (process.env.TEST_DATABASE_URL && /(_test|test_)/i.test(process.env.TEST_DATABASE_URL))
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.DATABASE_URL ??= "postgresql://simabi:simabi@localhost:5432/simabi_test";
process.env.JWT_ACCESS_SECRET ??= "test-access-secret-12345678901234567890";
process.env.JWT_REFRESH_SECRET ??= "test-refresh-secret-123456789012345678";
