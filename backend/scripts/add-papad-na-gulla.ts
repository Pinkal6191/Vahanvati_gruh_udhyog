import 'dotenv/config';
import { PrismaClient, SaleType } from '@prisma/client';

const prisma = new PrismaClient();

/**
 * Idempotent script to add the "Packet" unit and "Papad na Gulla" (પાપડ ના ગુલ્લા)
 * product with Retail / NRI / Wholesale pricing of Rs. 20 per Packet.
 * Safe for both local and production databases: strictly additive, never deletes or overwrites
 * existing balances or prices.
 */
async function main() {
  console.log('Checking Packet unit and Papad na Gulla product...');

  // 1. Ensure "Packet" unit exists (isWeightBased = false)
  let packetUnit = await prisma.unit.findFirst({
    where: {
      OR: [{ symbol: { equals: 'Packet', mode: 'insensitive' } }, { id: '00000000-0000-0000-0000-000000000004' }],
    },
  });

  if (!packetUnit) {
    packetUnit = await prisma.unit.create({
      data: {
        id: '00000000-0000-0000-0000-000000000004',
        name: 'Packet',
        symbol: 'Packet',
        isWeightBased: false,
        conversionFactorToBase: 1.0,
      },
    });
    console.log('Created unit: Packet', packetUnit.id);
  } else {
    console.log('Unit Packet already exists:', packetUnit.id);
  }

  // 2. Find or create Category & Subcategory (મઠીયા - પાપડ)
  let category = await prisma.category.findFirst({
    where: {
      OR: [
        { code: 'CAT_MATHIYA_PAPAD' },
        { name: { contains: 'પાપડ', mode: 'insensitive' } },
      ],
    },
  });

  if (!category) {
    category = await prisma.category.create({
      data: {
        name: 'મઠીયા - પાપડ',
        code: 'CAT_MATHIYA_PAPAD',
        displayOrder: 5,
        isActive: true,
      },
    });
    console.log('Created category:', category.name);
  }

  let subcategory = await prisma.subcategory.findFirst({
    where: {
      categoryId: category.id,
      OR: [
        { code: 'SUB_CAT_MATHIYA_PAPAD' },
        { name: { contains: 'પાપડ', mode: 'insensitive' } },
      ],
    },
  });

  if (!subcategory) {
    subcategory = await prisma.subcategory.create({
      data: {
        categoryId: category.id,
        name: 'મઠીયા - પાપડ',
        code: 'SUB_CAT_MATHIYA_PAPAD',
        isActive: true,
      },
    });
    console.log('Created subcategory:', subcategory.name);
  }

  // 3. Find or create Product "Papad na Gulla" / "પાપડ ના ગુલ્લા"
  let product = await prisma.product.findFirst({
    where: { code: 'PAPAD_GULLA' },
  });

  if (!product) {
    product = await prisma.product.create({
      data: {
        name: 'Papad na Gulla',
        gujaratiName: 'પાપડ ના ગુલ્લા',
        code: 'PAPAD_GULLA',
        subcategoryId: subcategory.id,
        primaryUnitId: packetUnit.id,
        isLooseWeightAllowed: false,
        isActive: true,
      },
    });
    console.log('Created product:', product.name, `(${product.id})`);
  } else {
    console.log('Product PAPAD_GULLA already exists:', product.id);
  }

  // 4. Ensure Stock row exists (never overwrite existing balance)
  const existingStock = await prisma.stock.findUnique({
    where: { productId: product.id },
  });

  if (!existingStock) {
    await prisma.stock.create({
      data: {
        productId: product.id,
        currentBalance: 0,
        minimumThreshold: 10,
      },
    });
    console.log('Created initial stock record (balance: 0 Packet, threshold: 10 Packet)');
  } else {
    console.log('Stock record already exists, balance preserved:', Number(existingStock.currentBalance));
  }

  // 5. Ensure active Retail, NRI, and Wholesale prices of Rs. 20 exist
  const tiers: SaleType[] = [SaleType.RETAIL, SaleType.NRI, SaleType.WHOLESALE];
  const adminUser = await prisma.user.findFirst({ where: { role: 'ADMIN' } });

  for (const tier of tiers) {
    const existingPrice = await prisma.productPrice.findFirst({
      where: {
        productId: product.id,
        packConfigId: null,
        pricingTier: tier,
        isActive: true,
      },
    });

    if (!existingPrice) {
      await prisma.productPrice.create({
        data: {
          productId: product.id,
          packConfigId: null,
          pricingTier: tier,
          rate: 20,
          isActive: true,
          createdById: adminUser?.id ?? null,
        },
      });
      console.log(`Created ${tier} price: Rs. 20 / Packet`);
    } else {
      console.log(`${tier} price already exists: Rs. ${Number(existingPrice.rate)}`);
    }
  }

  console.log('Done.');
}

main()
  .catch((err) => {
    console.error('Error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
