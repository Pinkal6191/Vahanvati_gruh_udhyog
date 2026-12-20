import { Prisma, SaleType } from '@prisma/client';
import { prisma } from '../../config/database.js';
import { NotFoundError, ConflictError, BadRequestError } from '../../common/errors/app-error.js';
import { AuditService } from '../audit/audit.service.js';
import {
  CreateCategoryInput,
  UpdateCategoryInput,
  CategoryQueryInput,
  CreateSubcategoryInput,
  UpdateSubcategoryInput,
  SubcategoryQueryInput,
  CreateUnitInput,
  UpdateUnitInput,
  UnitQueryInput,
  CreateProductInput,
  UpdateProductInput,
  ProductPackOptionInput,
  CreatePackConfigInput,
  ProductQueryInput,
} from './products.validation.js';

export class ProductsService {
  // ==========================================
  // CATEGORIES
  // ==========================================

  static async listCategories(query?: CategoryQueryInput) {
    const where: any = {};

    if (query?.status === 'active') {
      where.isActive = true;
    } else if (query?.status === 'inactive') {
      where.isActive = false;
    }

    if (query?.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { code: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    return prisma.category.findMany({
      where,
      orderBy: { displayOrder: 'asc' },
      include: {
        subcategories: {
          orderBy: { displayOrder: 'asc' },
          select: { id: true, name: true, code: true, isActive: true },
        },
      },
    });
  }

  static async getCategoryById(id: string) {
    const category = await prisma.category.findUnique({
      where: { id },
      include: {
        subcategories: {
          orderBy: { displayOrder: 'asc' },
        },
      },
    });

    if (!category) throw new NotFoundError('Category not found');
    return category;
  }

  static async createCategory(data: CreateCategoryInput, userId?: string, userRole = 'ADMIN') {
    const existing = await prisma.category.findUnique({ where: { code: data.code } });
    if (existing) throw new ConflictError(`Category code '${data.code}' already exists`);

    const category = await prisma.category.create({ data });

    await AuditService.log({
      userId,
      userRole,
      action: 'CATEGORY_CREATED',
      entityType: 'CATEGORY',
      entityId: category.id,
      newValues: category,
    });

    return category;
  }

  static async updateCategory(id: string, data: UpdateCategoryInput, userId?: string, userRole = 'ADMIN') {
    const oldCategory = await this.getCategoryById(id);

    if (data.code && data.code !== oldCategory.code) {
      const existing = await prisma.category.findUnique({ where: { code: data.code } });
      if (existing) throw new ConflictError(`Category code '${data.code}' already exists`);
    }

    const updated = await prisma.category.update({
      where: { id },
      data,
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'CATEGORY_UPDATED',
      entityType: 'CATEGORY',
      entityId: id,
      oldValues: oldCategory,
      newValues: updated,
    });

    return updated;
  }

  static async updateCategoryStatus(id: string, isActive: boolean, userId?: string, userRole = 'ADMIN') {
    const oldCategory = await this.getCategoryById(id);

    const updated = await prisma.category.update({
      where: { id },
      data: { isActive },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'CATEGORY_STATUS_CHANGED',
      entityType: 'CATEGORY',
      entityId: id,
      oldValues: { isActive: oldCategory.isActive },
      newValues: { isActive: updated.isActive },
    });

    return updated;
  }

  // ==========================================
  // SUBCATEGORIES
  // ==========================================

  static async listSubcategories(query?: SubcategoryQueryInput) {
    const where: any = {};

    if (query?.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (query?.status === 'active') {
      where.isActive = true;
    } else if (query?.status === 'inactive') {
      where.isActive = false;
    }

    if (query?.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { code: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    return prisma.subcategory.findMany({
      where,
      orderBy: { displayOrder: 'asc' },
      include: {
        category: {
          select: { id: true, name: true, code: true, isActive: true },
        },
      },
    });
  }

  static async getSubcategoryById(id: string) {
    const subcategory = await prisma.subcategory.findUnique({
      where: { id },
      include: { category: true },
    });

    if (!subcategory) throw new NotFoundError('Subcategory not found');
    return subcategory;
  }

  static async createSubcategory(data: CreateSubcategoryInput, userId?: string, userRole = 'ADMIN') {
    // Validate parent category exists
    const category = await prisma.category.findUnique({ where: { id: data.categoryId } });
    if (!category) throw new NotFoundError(`Parent Category ID '${data.categoryId}' not found`);

    const existing = await prisma.subcategory.findUnique({ where: { code: data.code } });
    if (existing) throw new ConflictError(`Subcategory code '${data.code}' already exists`);

    const subcategory = await prisma.subcategory.create({
      data,
      include: { category: true },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'SUBCATEGORY_CREATED',
      entityType: 'SUBCATEGORY',
      entityId: subcategory.id,
      newValues: subcategory,
    });

    return subcategory;
  }

  static async updateSubcategory(id: string, data: UpdateSubcategoryInput, userId?: string, userRole = 'ADMIN') {
    const oldSubcategory = await this.getSubcategoryById(id);

    if (data.categoryId && data.categoryId !== oldSubcategory.categoryId) {
      const category = await prisma.category.findUnique({ where: { id: data.categoryId } });
      if (!category) throw new NotFoundError(`Parent Category ID '${data.categoryId}' not found`);
    }

    if (data.code && data.code !== oldSubcategory.code) {
      const existing = await prisma.subcategory.findUnique({ where: { code: data.code } });
      if (existing) throw new ConflictError(`Subcategory code '${data.code}' already exists`);
    }

    const updated = await prisma.subcategory.update({
      where: { id },
      data,
      include: { category: true },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'SUBCATEGORY_UPDATED',
      entityType: 'SUBCATEGORY',
      entityId: id,
      oldValues: oldSubcategory,
      newValues: updated,
    });

    return updated;
  }

  static async updateSubcategoryStatus(id: string, isActive: boolean, userId?: string, userRole = 'ADMIN') {
    const oldSubcategory = await this.getSubcategoryById(id);

    const updated = await prisma.subcategory.update({
      where: { id },
      data: { isActive },
      include: { category: true },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'SUBCATEGORY_STATUS_CHANGED',
      entityType: 'SUBCATEGORY',
      entityId: id,
      oldValues: { isActive: oldSubcategory.isActive },
      newValues: { isActive: updated.isActive },
    });

    return updated;
  }

  // ==========================================
  // UNITS / WEIGHT CONFIGURATION
  // ==========================================

  static async listUnits(query?: UnitQueryInput) {
    const where: any = {};
    if (query?.status === 'active') {
      where.isActive = true;
    } else if (query?.status === 'inactive') {
      where.isActive = false;
    }

    return prisma.unit.findMany({
      where,
      orderBy: { name: 'asc' },
    });
  }

  static async getUnitById(id: string) {
    const unit = await prisma.unit.findUnique({ where: { id } });
    if (!unit) throw new NotFoundError('Unit not found');
    return unit;
  }

  static async createUnit(data: CreateUnitInput, userId?: string, userRole = 'ADMIN') {
    const unit = await prisma.unit.create({
      data: {
        name: data.name,
        symbol: data.symbol,
        isWeightBased: data.isWeightBased,
        conversionFactorToBase: data.conversionFactorToBase,
      },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'UNIT_CREATED',
      entityType: 'UNIT',
      entityId: unit.id,
      newValues: unit,
    });

    return unit;
  }

  static async updateUnit(id: string, data: UpdateUnitInput, userId?: string, userRole = 'ADMIN') {
    const oldUnit = await this.getUnitById(id);

    const updated = await prisma.unit.update({
      where: { id },
      data,
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'UNIT_UPDATED',
      entityType: 'UNIT',
      entityId: id,
      oldValues: oldUnit,
      newValues: updated,
    });

    return updated;
  }

  static async updateUnitStatus(id: string, isActive: boolean, userId?: string, userRole = 'ADMIN') {
    const oldUnit = await this.getUnitById(id);

    const updated = await prisma.unit.update({
      where: { id },
      data: { isActive },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'UNIT_STATUS_CHANGED',
      entityType: 'UNIT',
      entityId: id,
      oldValues: { isActive: oldUnit.isActive },
      newValues: { isActive: updated.isActive },
    });

    return updated;
  }

  // ==========================================
  // PRODUCTS & HIERARCHY VALIDATION
  // ==========================================

  static async listProducts(query?: Partial<ProductQueryInput>) {
    const page = query?.page ? Number(query.page) : 1;
    const limit = query?.limit ? Number(query.limit) : 50;
    const skip = (page - 1) * limit;
    const search = query?.search;
    const categoryId = query?.categoryId;
    const subcategoryId = query?.subcategoryId;
    const status = query?.status;

    const where: any = {};

    if (status === 'active') {
      where.isActive = true;
    } else if (status === 'inactive') {
      where.isActive = false;
    }

    if (subcategoryId) {
      where.subcategoryId = subcategoryId;
    }

    if (categoryId) {
      where.subcategory = { categoryId };
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { code: { contains: search, mode: 'insensitive' } },
        { barcode: { contains: search } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.product.findMany({
        where,
        skip,
        take: limit,
        orderBy: { name: 'asc' },
        include: {
          subcategory: {
            include: { category: true },
          },
          primaryUnit: true,
          packConfigurations: {
            where: { isActive: true },
            orderBy: { displayOrder: 'asc' },
          },
          stock: {
            select: { currentBalance: true, minimumThreshold: true },
          },
          prices: {
            where: { isActive: true },
            select: {
              id: true,
              packConfigId: true,
              pricingTier: true,
              rate: true,
              isActive: true,
              effectiveFrom: true,
              effectiveTo: true,
            },
            orderBy: { effectiveFrom: 'desc' },
          },
        },
      }),
      prisma.product.count({ where }),
    ]);

    const now = new Date();
    const mappedItems = items.map((p: any) => {
      const isPriceApplicableForList = (pr: any) => {
        if (!pr.isActive) return false;
        if (pr.effectiveFrom && new Date(pr.effectiveFrom) > now) return false;
        if (pr.effectiveTo && new Date(pr.effectiveTo) < now) return false;
        return true;
      };

      // Ensure pack configurations with active, effective prices precede unpriced duplicates of the same weight
      const sortedPacks = [...(p.packConfigurations || [])].sort((a: any, b: any) => {
        if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
        const aHasPrice = (p.prices || []).some((pr: any) => pr.packConfigId === a.id && isPriceApplicableForList(pr));
        const bHasPrice = (p.prices || []).some((pr: any) => pr.packConfigId === b.id && isPriceApplicableForList(pr));
        if (aHasPrice && !bHasPrice) return -1;
        if (!aHasPrice && bHasPrice) return 1;
        return 0;
      });

      const filterBasePrice = (tierMatch: (tier: string) => boolean) => {
        const matching = (p.prices || []).filter(
          (pr: any) => !pr.packConfigId && tierMatch(pr.pricingTier) && isPriceApplicableForList(pr)
        );
        matching.sort((a: any, b: any) => new Date(b.effectiveFrom || 0).getTime() - new Date(a.effectiveFrom || 0).getTime());
        return matching[0];
      };

      const baseRetail = filterBasePrice((t) => t === 'RETAIL' || t === 'INDIAN');
      const baseNri = filterBasePrice((t) => t === 'NRI');
      const baseWholesale = filterBasePrice((t) => t === 'WHOLESALE');
      return {
        ...p,
        packConfigurations: sortedPacks,
        // Legacy backward compatibility for existing frontend
        indianPrice: baseRetail ? Number(baseRetail.rate) : null,
        retailPrice: baseRetail ? Number(baseRetail.rate) : null,
        nriPrice: baseNri ? Number(baseNri.rate) : null,
        wholesalePrice: baseWholesale ? Number(baseWholesale.rate) : null,
      };
    });

    return {
      items: mappedItems,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  static async getProductById(id: string) {
    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        subcategory: {
          include: { category: true },
        },
        primaryUnit: true,
        packConfigurations: {
          where: { isActive: true },
          orderBy: { displayOrder: 'asc' },
          include: { unit: true },
        },
        prices: {
          where: { isActive: true },
          select: {
            id: true,
            packConfigId: true,
            pricingTier: true,
            rate: true,
            isActive: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
          orderBy: { effectiveFrom: 'desc' },
        },
        stock: true,
      },
    });

    if (!product) throw new NotFoundError('Product not found');
    return product;
  }

  private static async syncProductPackOptions(
    tx: Prisma.TransactionClient,
    productId: string,
    packOptions: ProductPackOptionInput[],
    fallbackUnitId: string,
    userId?: string
  ) {
    const gramUnit =
      (await tx.unit.findFirst({
        where: { isWeightBased: true, symbol: { equals: 'gm', mode: 'insensitive' }, isActive: true },
      })) ||
      (await tx.unit.findFirst({
        where: { isWeightBased: true, conversionFactorToBase: 1, isActive: true },
      }));
    const packUnitId = gramUnit?.id || fallbackUnitId;

    const existingPacks = await tx.productPackConfiguration.findMany({
      where: { productId, isActive: true },
      orderBy: { displayOrder: 'asc' },
    });

    const keptPackIds: string[] = [];
    const sortedOptions = [...packOptions].sort(
      (a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0) || a.weightInGrams - b.weightInGrams
    );

    for (let idx = 0; idx < sortedOptions.length; idx++) {
      const opt = sortedOptions[idx];
      const existingMatch = existingPacks.find(
        (ep) =>
          !keptPackIds.includes(ep.id) &&
          Math.abs(Number(ep.weightInBaseUnits) - opt.weightInGrams) < 0.001
      );

      let packId: string;
      const orderVal = opt.displayOrder ?? idx;
      if (existingMatch) {
        await tx.productPackConfiguration.update({
          where: { id: existingMatch.id },
          data: {
            packName: opt.packName,
            weightInBaseUnits: new Prisma.Decimal(opt.weightInGrams),
            unitId: packUnitId,
            displayOrder: orderVal,
            isActive: true,
          },
        });
        packId = existingMatch.id;
      } else {
        const createdPack = await tx.productPackConfiguration.create({
          data: {
            productId,
            packName: opt.packName,
            weightInBaseUnits: new Prisma.Decimal(opt.weightInGrams),
            unitId: packUnitId,
            displayOrder: orderVal,
            isActive: true,
          },
        });
        packId = createdPack.id;
      }
      keptPackIds.push(packId);

      const tierRates: Array<[SaleType, number | null | undefined]> = [
        [SaleType.RETAIL, opt.retailPrice],
        [SaleType.NRI, opt.nriPrice],
        [SaleType.WHOLESALE, opt.wholesalePrice],
      ];

      for (const [tier, tierRate] of tierRates) {
        const existingTierPrices = await tx.productPrice.findMany({
          where: {
            productId,
            packConfigId: packId,
            pricingTier: tier,
            isActive: true,
          },
          orderBy: { effectiveFrom: 'desc' },
        });

        if (tierRate !== undefined && tierRate !== null && tierRate > 0) {
          if (existingTierPrices.length > 0) {
            await tx.productPrice.update({
              where: { id: existingTierPrices[0].id },
              data: { rate: new Prisma.Decimal(tierRate) },
            });
            if (existingTierPrices.length > 1) {
              await tx.productPrice.updateMany({
                where: { id: { in: existingTierPrices.slice(1).map((p) => p.id) } },
                data: { isActive: false },
              });
            }
          } else {
            await tx.productPrice.create({
              data: {
                productId,
                packConfigId: packId,
                pricingTier: tier,
                rate: new Prisma.Decimal(tierRate),
                isActive: true,
                createdById: userId ?? null,
              },
            });
          }
        } else if (tierRate === null && existingTierPrices.length > 0) {
          await tx.productPrice.updateMany({
            where: { id: { in: existingTierPrices.map((p) => p.id) } },
            data: { isActive: false },
          });
        }
      }
    }

    const deactivatedPackIds = existingPacks
      .filter((ep) => !keptPackIds.includes(ep.id))
      .map((ep) => ep.id);

    if (deactivatedPackIds.length > 0) {
      await tx.productPackConfiguration.updateMany({
        where: { id: { in: deactivatedPackIds } },
        data: { isActive: false },
      });
      await tx.productPrice.updateMany({
        where: { productId, packConfigId: { in: deactivatedPackIds }, isActive: true },
        data: { isActive: false },
      });
    }
  }

  /**
   * Creates a product with strict hierarchy validation:
   * Verifies that subcategoryId belongs to categoryId if categoryId is supplied.
   */
  static async createProduct(data: CreateProductInput, userId?: string, userRole = 'ADMIN') {
    // 1. Verify Subcategory exists
    const subcategory = await prisma.subcategory.findUnique({
      where: { id: data.subcategoryId },
      include: { category: true },
    });

    if (!subcategory) {
      throw new NotFoundError(`Subcategory ID '${data.subcategoryId}' not found`);
    }

    // 2. Hierarchy Validation (Section 11 & 33)
    if (data.categoryId && data.categoryId !== subcategory.categoryId) {
      throw new BadRequestError(
        `Hierarchy mismatch: Subcategory '${subcategory.name}' belongs to Category '${subcategory.category.name}', not the provided Category ID '${data.categoryId}'`
      );
    }

    // 3. Verify Unit exists
    const unit = await prisma.unit.findUnique({ where: { id: data.primaryUnitId } });
    if (!unit) {
      throw new NotFoundError(`Primary Unit ID '${data.primaryUnitId}' not found`);
    }

    // 4. Verify unique product code
    const existing = await prisma.product.findUnique({ where: { code: data.code } });
    if (existing) {
      throw new ConflictError(`Product code '${data.code}' already exists`);
    }

    const { categoryId: _catId, minimumStockThreshold, packOptions, ...productData } = data;

    // 5. Create Product, initialize 0 stock, and sync pack options if supplied
    return prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          ...productData,
          stock: {
            create: {
              currentBalance: 0.0,
              minimumThreshold: minimumStockThreshold || 0.0,
            },
          },
        },
      });

      if (packOptions !== undefined && unit.isWeightBased) {
        await this.syncProductPackOptions(tx, created.id, packOptions, data.primaryUnitId, userId);
      }

      const product = await tx.product.findUniqueOrThrow({
        where: { id: created.id },
        include: {
          subcategory: { include: { category: true } },
          primaryUnit: true,
          packConfigurations: {
            where: { isActive: true },
            orderBy: { displayOrder: 'asc' },
          },
          prices: {
            where: { isActive: true },
            select: { id: true, packConfigId: true, pricingTier: true, rate: true, isActive: true },
          },
          stock: true,
        },
      });

      await AuditService.log({
        userId,
        userRole,
        action: 'PRODUCT_CREATED',
        entityType: 'PRODUCT',
        entityId: product.id,
        newValues: product,
      });

      return product;
    });
  }

  static async updateProduct(id: string, data: UpdateProductInput, userId?: string, userRole = 'ADMIN') {
    const oldProduct = await this.getProductById(id);

    // If subcategory or category is updated, validate hierarchy
    const targetSubcategoryId = data.subcategoryId || oldProduct.subcategoryId;
    const targetCategoryId = data.categoryId || oldProduct.subcategory.categoryId;

    if (data.subcategoryId || data.categoryId) {
      const subcategory = await prisma.subcategory.findUnique({
        where: { id: targetSubcategoryId },
        include: { category: true },
      });

      if (!subcategory) {
        throw new NotFoundError(`Subcategory ID '${targetSubcategoryId}' not found`);
      }

      if (targetCategoryId && subcategory.categoryId !== targetCategoryId) {
        throw new BadRequestError(
          `Hierarchy mismatch: Subcategory '${subcategory.name}' belongs to Category '${subcategory.category.name}', not the provided Category ID '${targetCategoryId}'`
        );
      }
    }

    if (data.code && data.code !== oldProduct.code) {
      const existing = await prisma.product.findUnique({ where: { code: data.code } });
      if (existing) throw new ConflictError(`Product code '${data.code}' already exists`);
    }

    const { categoryId: _catId, minimumStockThreshold, packOptions, ...updateData } = data;
    const targetUnitId = data.primaryUnitId || oldProduct.primaryUnitId;

    return prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id },
        data: {
          ...updateData,
          ...(minimumStockThreshold !== undefined && {
            stock: {
              upsert: {
                create: {
                  currentBalance: 0.0,
                  minimumThreshold: minimumStockThreshold,
                },
                update: {
                  minimumThreshold: minimumStockThreshold,
                },
              },
            },
          }),
        },
      });

      if (packOptions !== undefined) {
        const targetUnit = await tx.unit.findUnique({ where: { id: targetUnitId } });
        if (targetUnit && !targetUnit.isWeightBased) {
          await this.syncProductPackOptions(tx, id, [], targetUnitId, userId);
        } else {
          await this.syncProductPackOptions(tx, id, packOptions, targetUnitId, userId);
        }
      }

      const updated = await tx.product.findUniqueOrThrow({
        where: { id },
        include: {
          subcategory: { include: { category: true } },
          primaryUnit: true,
          packConfigurations: {
            where: { isActive: true },
            orderBy: { displayOrder: 'asc' },
          },
          prices: {
            where: { isActive: true },
            select: { id: true, packConfigId: true, pricingTier: true, rate: true, isActive: true },
          },
          stock: true,
        },
      });

      await AuditService.log({
        userId,
        userRole,
        action: 'PRODUCT_UPDATED',
        entityType: 'PRODUCT',
        entityId: id,
        oldValues: oldProduct,
        newValues: updated,
      });

      return updated;
    });
  }

  static async updateProductStatus(id: string, isActive: boolean, userId?: string, userRole = 'ADMIN') {
    const oldProduct = await this.getProductById(id);

    const updated = await prisma.product.update({
      where: { id },
      data: { isActive },
      include: {
        subcategory: { include: { category: true } },
        primaryUnit: true,
      },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'PRODUCT_STATUS_CHANGED',
      entityType: 'PRODUCT',
      entityId: id,
      oldValues: { isActive: oldProduct.isActive },
      newValues: { isActive: updated.isActive },
    });

    return updated;
  }

  static async addPackConfiguration(data: CreatePackConfigInput, userId?: string, userRole = 'ADMIN') {
    await this.getProductById(data.productId);

    const unit = await prisma.unit.findUnique({ where: { id: data.unitId } });
    if (!unit) throw new NotFoundError('Unit not found');

    const pack = await prisma.productPackConfiguration.create({
      data: {
        productId: data.productId,
        packName: data.packName,
        weightInBaseUnits: data.weightInBaseUnits,
        unitId: data.unitId,
        displayOrder: data.displayOrder,
      },
      include: { unit: true },
    });

    await AuditService.log({
      userId,
      userRole,
      action: 'PRODUCT_PACK_CONFIG_ADDED',
      entityType: 'PRODUCT_PACK_CONFIG',
      entityId: pack.id,
      newValues: pack,
    });

    return pack;
  }
}
