import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();
dotenv.config({ path: path.resolve(process.cwd(), 'backend/.env') });

// Safe boolean parsing that correctly treats "false", "0", "no", and "" as false
const booleanEnv = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (val === undefined || val === null) return defaultValue;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') {
      const trimmed = val.trim().toLowerCase();
      if (['true', '1', 'yes'].includes(trimmed)) return true;
      if (['false', '0', 'no', ''].includes(trimmed)) return false;
    }
    return Boolean(val);
  }, z.boolean());

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(5000),
  API_PREFIX: z.string().default('/api/v1'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  JWT_ACCESS_SECRET: z.string().default('vahanvati_dev_access_secret_key'),
  JWT_REFRESH_SECRET: z.string().default('vahanvati_dev_refresh_secret_key'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  CORS_ORIGIN: z.string().default('*'),
  INVOICE_PREFIX: z.string().default('VGU'),
  DEFAULT_CUSTOMER_TYPE: z.enum(['INDIAN', 'NRI']).default('INDIAN'),
  ALLOW_NEGATIVE_STOCK: booleanEnv(false),
  ENABLE_CREDIT_SALES: booleanEnv(true),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:', parsed.error.format());
  process.exit(1);
}

export const env = parsed.data;
