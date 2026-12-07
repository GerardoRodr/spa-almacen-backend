import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import {
  Currency,
  DiscountType,
  ItemType,
  MovementType,
  WarehouseType,
  Role,
} from '@prisma/client';
import { PurchasesService } from './purchases.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SequenceGeneratorService } from '../../common/services/sequence-generator.service.js';
import { StorageService } from '../documents/storage.service.js';

describe('PurchasesService', () => {
  let service: PurchasesService;
  let sequenceGenerator: {
    getNextCode: ReturnType<typeof vi.fn>;
  };
  let storageService: {
    deleteFile: ReturnType<typeof vi.fn>;
  };
  let prisma: {
    userWarehouse: {
      findMany: ReturnType<typeof vi.fn>;
    };
    supplier: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    warehouse: {
      findUnique: ReturnType<typeof vi.fn>;
    };
    item: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
    };
    stock: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
      update?: ReturnType<typeof vi.fn>;
    };
    purchaseDetail: {
      findMany: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update?: ReturnType<typeof vi.fn>;
    };
    purchase: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      aggregate?: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update?: ReturnType<typeof vi.fn>;
      updateMany?: ReturnType<typeof vi.fn>;
      delete?: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    sequenceGenerator = {
      getNextCode: vi.fn().mockImplementation((_tx, prefix, targetYear) => {
        const year = targetYear ?? 2026;
        return `${prefix}-${year}-00001`;
      }),
    };

    storageService = {
      deleteFile: vi.fn().mockResolvedValue(undefined),
    };

    prisma = {
      userWarehouse: {
        findMany: vi.fn().mockResolvedValue([{ warehouseId: 'wh-central' }]),
      },
      supplier: {
        findUnique: vi.fn(),
      },
      warehouse: {
        findUnique: vi.fn(),
      },
      item: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
      },
      stock: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        upsert: vi.fn(),
        update: vi.fn(),
      },
      purchaseDetail: {
        findMany: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      purchase: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        count: vi.fn(),
        aggregate: vi.fn().mockResolvedValue({
          _sum: { subtotalPEN: 0, igvAmountPEN: 0, totalAmountPEN: 0 },
        }),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn(),
        delete: vi.fn(),
      },
      $transaction: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PurchasesService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: SequenceGeneratorService,
          useValue: sequenceGenerator,
        },
        {
          provide: StorageService,
          useValue: storageService,
        },
      ],
    }).compile();

    service = module.get<PurchasesService>(PurchasesService);
  });

  it('debe estar definido', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('debe retornar listado paginado de facturas de compra', async () => {
      const mockPurchases = [
        {
          id: 'purch-1',
          invoiceSeries: 'F001-001',
          supplier: { id: 'sup-1', businessName: 'ACEROS AREQUIPA' },
          _count: { details: 1, documents: 0 },
        },
      ];

      prisma.purchase.count.mockResolvedValue(1);
      prisma.purchase.findMany.mockResolvedValue(mockPurchases);

      const result = await service.findAll({ page: 1, limit: 10 });
      expect(result.data).toEqual(mockPurchases);
      expect(result.meta.total).toBe(1);
    });

    it('debe filtrar por almacenes autorizados si el usuario es WAREHOUSE_KEEPER', async () => {
      prisma.purchase.count.mockResolvedValue(1);
      prisma.purchase.findMany.mockResolvedValue([]);

      await service.findAll(
        { page: 1, limit: 10 },
        { id: 'user-keeper', role: Role.WAREHOUSE_KEEPER },
      );

      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            warehouseId: { in: ['wh-central'] },
          }),
        }),
      );
    });

    it('debe lanzar ForbiddenException si WAREHOUSE_KEEPER filtra por un almacen no asignado', async () => {
      await expect(
        service.findAll(
          { warehouseId: 'wh-otra-obra' },
          { id: 'user-keeper', role: Role.WAREHOUSE_KEEPER },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe calcular summary filtrado y globalSummary estable de la sede cuando hay filtros de busqueda', async () => {
      prisma.purchase.count
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(15);
      prisma.purchase.findMany.mockResolvedValue([]);
      prisma.purchase
        .aggregate!.mockResolvedValueOnce({
          _sum: { subtotalPEN: 100, igvAmountPEN: 18, totalAmountPEN: 118 },
        })
        .mockResolvedValueOnce({
          _sum: { subtotalPEN: 1000, igvAmountPEN: 180, totalAmountPEN: 1180 },
        });

      const result = await service.findAll({
        invoiceSeries: '001',
        warehouseId: 'wh-1',
        voidFilter: 'ACTIVE_ONLY',
      });

      expect(result.summary).toEqual({
        totalCount: 2,
        totalSubtotalPEN: 100,
        totalIgvPEN: 18,
        totalAmountPEN: 118,
      });
      expect(result.globalSummary).toEqual({
        totalCount: 15,
        totalSubtotalPEN: 1000,
        totalIgvPEN: 180,
        totalAmountPEN: 1180,
      });

      expect(prisma.purchase.count).toHaveBeenCalledTimes(2);
      expect(prisma.purchase.count).toHaveBeenNthCalledWith(2, {
        where: { warehouseId: 'wh-1', isReverted: false },
      });
      expect(prisma.purchase.aggregate).toHaveBeenCalledTimes(2);
      expect(prisma.purchase.aggregate).toHaveBeenNthCalledWith(2, {
        where: { warehouseId: 'wh-1', isReverted: false },
        _sum: {
          subtotalPEN: true,
          igvAmountPEN: true,
          totalAmountPEN: true,
        },
      });
    });

    it('debe retornar globalSummary igual a summary sin duplicar consultas cuando no hay filtros de busqueda', async () => {
      prisma.purchase.count.mockResolvedValueOnce(15);
      prisma.purchase.findMany.mockResolvedValue([]);
      prisma.purchase.aggregate!.mockResolvedValueOnce({
        _sum: { subtotalPEN: 1000, igvAmountPEN: 180, totalAmountPEN: 1180 },
      });

      const result = await service.findAll({
        warehouseId: 'wh-1',
        voidFilter: 'ACTIVE_ONLY',
      });

      expect(result.summary).toEqual({
        totalCount: 15,
        totalSubtotalPEN: 1000,
        totalIgvPEN: 180,
        totalAmountPEN: 1180,
      });
      expect(result.globalSummary).toEqual(result.summary);
      expect(prisma.purchase.count).toHaveBeenCalledTimes(1);
      expect(prisma.purchase.aggregate).toHaveBeenCalledTimes(1);
    });

    it('debe ordenar por cercania a approximateAmount con desempate por issueDate desc y forzar meta.limit minimo de 10', async () => {
      prisma.purchase.count.mockResolvedValueOnce(4);
      prisma.purchase.findMany
        .mockResolvedValueOnce([
          {
            id: 'p-far',
            totalAmountPEN: 150,
            issueDate: new Date('2026-09-10T10:00:00.000Z'),
          },
          {
            id: 'p-tie-old',
            totalAmountPEN: 90,
            issueDate: new Date('2026-09-01T10:00:00.000Z'),
          },
          {
            id: 'p-tie-new',
            totalAmountPEN: 110,
            issueDate: new Date('2026-09-05T10:00:00.000Z'),
          },
          {
            id: 'p-exact',
            totalAmountPEN: 100,
            issueDate: new Date('2026-09-02T10:00:00.000Z'),
          },
        ])
        .mockResolvedValueOnce([
          { id: 'p-far', totalAmountPEN: 150 },
          { id: 'p-exact', totalAmountPEN: 100 },
          { id: 'p-tie-old', totalAmountPEN: 90 },
          { id: 'p-tie-new', totalAmountPEN: 110 },
        ]);

      const result = await service.findAll({
        page: 1,
        limit: 5,
        approximateAmount: 100,
      });

      expect(result.meta.limit).toBe(10);
      expect(result.data.map((d) => d.id)).toEqual([
        'p-exact',
        'p-tie-new',
        'p-tie-old',
        'p-far',
      ]);
      expect(prisma.purchase.findMany).toHaveBeenCalledTimes(2);
      expect(prisma.purchase.findMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          select: {
            id: true,
            totalAmountPEN: true,
            issueDate: true,
          },
        }),
      );
      expect(prisma.purchase.findMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: {
            id: { in: ['p-exact', 'p-tie-new', 'p-tie-old', 'p-far'] },
          },
        }),
      );
    });

    it('debe ignorar approximateAmount cuando el rol es WAREHOUSE_KEEPER y mantener orderBy issueDate desc', async () => {
      prisma.purchase.count.mockResolvedValueOnce(1);
      prisma.purchase.findMany.mockResolvedValueOnce([]);

      const result = await service.findAll(
        { page: 1, limit: 5, approximateAmount: 450 },
        { id: 'user-keeper', role: Role.WAREHOUSE_KEEPER },
      );

      expect(result.meta.limit).toBe(5);
      expect(prisma.purchase.findMany).toHaveBeenCalledTimes(1);
      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: 5,
          orderBy: { issueDate: 'desc' },
          where: expect.objectContaining({
            warehouseId: { in: ['wh-central'] },
          }),
        }),
      );
    });

    it('debe retornar data vacio sin segunda llamada a findMany cuando no hay candidatos para approximateAmount', async () => {
      prisma.purchase.count.mockResolvedValueOnce(0);
      prisma.purchase.findMany.mockResolvedValueOnce([]);

      const result = await service.findAll({
        page: 1,
        limit: 10,
        approximateAmount: 500,
      });

      expect(result.data).toEqual([]);
      expect(prisma.purchase.findMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('findOne', () => {
    it('debe retornar el detalle de la compra si existe', async () => {
      const mockPurchase = {
        id: 'purch-1',
        warehouseId: 'wh-central',
        invoiceSeries: 'F001-001',
        details: [],
        supplier: {},
        documents: [],
      };

      prisma.purchase.findUnique.mockResolvedValue(mockPurchase);

      const result = await service.findOne('purch-1');
      expect(result).toEqual(mockPurchase);
    });

    it('debe permitir consultar a WAREHOUSE_KEEPER si la compra pertenece a su sede asignada', async () => {
      const mockPurchase = {
        id: 'purch-1',
        warehouseId: 'wh-central',
        invoiceSeries: 'F001-001',
      };
      prisma.purchase.findUnique.mockResolvedValue(mockPurchase);

      const result = await service.findOne('purch-1', {
        id: 'user-keeper',
        role: Role.WAREHOUSE_KEEPER,
      });
      expect(result).toEqual(mockPurchase);
    });

    it('debe lanzar ForbiddenException si WAREHOUSE_KEEPER consulta una compra de otra sede', async () => {
      const mockPurchase = {
        id: 'purch-2',
        warehouseId: 'wh-otra-obra',
        invoiceSeries: 'F001-002',
      };
      prisma.purchase.findUnique.mockResolvedValue(mockPurchase);

      await expect(
        service.findOne('purch-2', {
          id: 'user-keeper',
          role: Role.WAREHOUSE_KEEPER,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe lanzar NotFoundException si la compra no existe', async () => {
      prisma.purchase.findUnique.mockResolvedValue(null);

      await expect(service.findOne('inexistente')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create - Validaciones previas', () => {
    const baseDto = {
      supplierId: 'sup-1',
      centralWarehouseId: 'wh-central',
      invoiceSeries: 'F001-0004523',
      currency: Currency.PEN,
      exchangeRate: 1.0,
      issueDate: '2026-09-22T10:00:00.000Z',
      subtotalPEN: 28500.0,
      igvAmountPEN: 5130.0,
      totalAmountPEN: 33630.0,
      items: [
        {
          itemId: 'item-cemento',
          purchaseUnit: 'BOLSA',
          conversionFactor: 1.0,
          purchaseQty: 1000,
          unitPriceOriginal: 28.5,
        },
      ],
    };

    it('debe lanzar NotFoundException si el proveedor no existe', async () => {
      prisma.supplier.findUnique.mockResolvedValue(null);

      await expect(service.create(baseDto, 'user-admin')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('debe lanzar NotFoundException si el almacen no existe', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue(null);

      await expect(service.create(baseDto, 'user-admin')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('debe registrar exitosamente compra si el almacen es de tipo PROJECT_SITE', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-obra',
        type: WarehouseType.PROJECT_SITE,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-01', name: 'Cemento', baseUnit: 'BOLSA' },
      ]);

      const mockTx = {
        movement: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation((args) => ({ id: 'mov-1', ...args.data })),
        },
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-1', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'detail-1', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (callback) => callback(mockTx));

      const result = await service.create(
        { ...baseDto, warehouseId: 'wh-obra', centralWarehouseId: undefined },
        'user-admin',
      );

      expect(result.id).toBe('purch-1');
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            destWarehouseId: 'wh-obra',
          }),
        }),
      );
    });

    it('debe lanzar BadRequestException si algun item no existe en catalogo', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([]); // Vacio: item no encontrado

      await expect(service.create(baseDto, 'user-admin')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar BadRequestException si hasIgv es false pero igvAmountPEN es mayor a cero', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-01', name: 'Cemento', baseUnit: 'BOLSA' },
      ]);

      const invalidDto = {
        ...baseDto,
        hasIgv: false,
        igvAmountPEN: 100,
        subtotalPEN: 1000,
        totalAmountPEN: 1000,
      };

      await expect(service.create(invalidDto, 'user-admin')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar BadRequestException si hasIgv es false pero totalAmountPEN difiere de subtotalPEN', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-01', name: 'Cemento', baseUnit: 'BOLSA' },
      ]);

      const invalidDto = {
        ...baseDto,
        hasIgv: false,
        igvAmountPEN: 0,
        subtotalPEN: 1000,
        totalAmountPEN: 1180,
      };

      await expect(service.create(invalidDto, 'user-admin')).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar BadRequestException si hasIgv es true pero totalAmountPEN no coincide con subtotal + igv', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-01', name: 'Cemento', baseUnit: 'BOLSA' },
      ]);

      const invalidDto = {
        ...baseDto,
        hasIgv: true,
        subtotalPEN: 1000,
        igvAmountPEN: 180,
        totalAmountPEN: 1500, // Inconsistente
      };

      await expect(service.create(invalidDto, 'user-admin')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('create - Calculo de CPP y Transaccion Atomica', () => {
    it('debe recalcular CPP correctamente cuando existe stock previo', async () => {
      const dto = {
        supplierId: 'sup-1',
        centralWarehouseId: 'wh-central',
        invoiceSeries: 'F001-0004523',
        currency: Currency.PEN,
        exchangeRate: 1.0,
        issueDate: '2026-09-22T10:00:00.000Z',
        subtotalPEN: 28500.0,
        igvAmountPEN: 5130.0,
        totalAmountPEN: 33630.0,
        items: [
          {
            itemId: 'item-cemento',
            purchaseUnit: 'BOLSA',
            conversionFactor: 1.0,
            purchaseQty: 1000,
            unitPriceOriginal: 28.5,
          },
        ],
      };

      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-PORT-T1', name: 'Cemento Portland' },
      ]);

      // Mock de transaccion
      const mockTx = {
        movement: {
          findFirst: vi.fn().mockResolvedValue(null), // Ningun movimiento previo -> MOV-2026-00001
          create: vi.fn().mockImplementation((args) => ({
            id: 'mov-1',
            ...args.data,
          })),
        },
        purchase: {
          create: vi.fn().mockImplementation((args) => ({
            id: 'purch-1',
            ...args.data,
          })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({
            id: 'detail-1',
            ...args.data,
          })),
        },
        stock: {
          // Stock previo: 500 bolsas a CPP 27.00
          findUnique: vi.fn().mockResolvedValue({
            warehouseId: 'wh-central',
            itemId: 'item-cemento',
            physicalQty: 500,
            averageCost: 27.0,
          }),
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        return callback(mockTx);
      });

      const result = await service.create(dto, 'user-admin');

      expect(result.id).toBe('purch-1');
      expect(result.movementNumber).toMatch(/^MOV-\d{4}-00001$/);
      // Calculo: ((500 * 27) + (1000 * 28.5)) / (500 + 1000) = (13500 + 28500) / 1500 = 42000 / 1500 = 28.00
      expect(result.details[0].newWarehouseAverageCost).toBe(28.0);
      expect(result.details[0].newWarehousePhysicalQty).toBe(1500);

      // Verificar upsert en stock
      expect(mockTx.stock.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: {
            physicalQty: 1500,
            averageCost: 28.0,
          },
        }),
      );

      // Verificar creacion de movimiento inmutable
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: MovementType.PURCHASE_ENTRY,
            destWarehouseId: 'wh-central',
            originWarehouseId: null,
            userId: 'user-admin',
          }),
        }),
      );
    });

    it('debe calcular CPP directo cuando no existe stock previo (primer ingreso)', async () => {
      const dto = {
        supplierId: 'sup-1',
        centralWarehouseId: 'wh-central',
        invoiceSeries: 'F001-0004524',
        currency: Currency.PEN,
        exchangeRate: 1.0,
        issueDate: '2026-09-22T10:00:00.000Z',
        subtotalPEN: 10000.0,
        totalAmountPEN: 11800.0,
        items: [
          {
            itemId: 'item-disco',
            purchaseUnit: 'UND',
            conversionFactor: 1.0,
            purchaseQty: 200,
            unitPriceOriginal: 50.0,
          },
        ],
      };

      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-disco', sku: 'HERR-DISC-07', name: 'Disco de Corte' },
      ]);

      const mockTx = {
        movement: {
          findFirst: vi.fn().mockResolvedValue({ movementNumber: 'MOV-2026-00001' }),
          create: vi.fn().mockImplementation((args) => ({ id: 'mov-2', ...args.data })),
        },
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-2', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'detail-2', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null), // Sin stock previo
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        return callback(mockTx);
      });

      sequenceGenerator.getNextCode.mockResolvedValueOnce('MOV-2026-00002');

      const result = await service.create(dto, 'user-admin');

      expect(result.movementNumber).toBe('MOV-2026-00002');
      // Primer ingreso: nuevo CPP = unitCostBasePEN = 50.00
      expect(result.details[0].newWarehouseAverageCost).toBe(50.0);
      expect(result.details[0].newWarehousePhysicalQty).toBe(200);
    });

    it('debe manejar compras en USD aplicando el tipo de cambio', async () => {
      const dto = {
        supplierId: 'sup-1',
        centralWarehouseId: 'wh-central',
        invoiceSeries: 'E001-0001',
        currency: Currency.USD,
        exchangeRate: 3.8, // Tipo de cambio 3.80 PEN por USD
        issueDate: '2026-09-22T10:00:00.000Z',
        subtotalPEN: 3800.0,
        totalAmountPEN: 3800.0,
        items: [
          {
            itemId: 'item-herramienta',
            purchaseUnit: 'UND',
            conversionFactor: 1.0,
            purchaseQty: 10,
            unitPriceOriginal: 100.0, // 100 USD = 380 PEN
          },
        ],
      };

      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-herramienta', sku: 'HERR-ROTO-01', name: 'Rotomartillo' },
      ]);

      const mockTx = {
        movement: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation((args) => ({ id: 'mov-3', ...args.data })),
        },
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-3', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'detail-3', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        return callback(mockTx);
      });

      const result = await service.create(dto, 'user-admin');

      // 100 USD * 3.80 = 380.00 PEN
      expect(result.details[0].unitCostBasePEN).toBe(380.0);
      expect(result.details[0].newWarehouseAverageCost).toBe(380.0);
    });

    it('debe manejar unidades de compra con factor de conversion', async () => {
      const dto = {
        supplierId: 'sup-1',
        centralWarehouseId: 'wh-central',
        invoiceSeries: 'F001-0005',
        currency: Currency.PEN,
        exchangeRate: 1.0,
        issueDate: '2026-09-22T10:00:00.000Z',
        subtotalPEN: 10000.0,
        totalAmountPEN: 11800.0,
        items: [
          {
            itemId: 'item-cemento',
            purchaseUnit: 'PALLET', // 1 PALLET = 40 BOLSAS
            conversionFactor: 40.0,
            purchaseQty: 10, // 10 Pallets = 400 Bolsas
            unitPriceOriginal: 1000.0, // 1000 PEN por Pallet -> 1000 / 40 = 25 PEN por Bolsa
          },
        ],
      };

      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-PORT-T1', name: 'Cemento' },
      ]);

      const mockTx = {
        movement: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation((args) => ({ id: 'mov-4', ...args.data })),
        },
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-4', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'detail-4', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        return callback(mockTx);
      });

      const result = await service.create(dto, 'user-admin');

      expect(result.details[0].baseQty).toBe(400); // 10 * 40
      expect(result.details[0].unitCostBasePEN).toBe(25.0); // 1000 / 40
      expect(result.details[0].newWarehouseAverageCost).toBe(25.0);
    });

    it('debe registrar exitosamente una compra sin IGV con voucherType y computar costo directo integro al CPP', async () => {
      const dto = {
        supplierId: 'sup-1',
        centralWarehouseId: 'wh-central',
        invoiceSeries: 'RH01-00012',
        voucherType: 'RECIBO',
        hasIgv: false,
        currency: Currency.PEN,
        exchangeRate: 1.0,
        issueDate: '2026-09-22T10:00:00.000Z',
        subtotalPEN: 1500.0,
        igvAmountPEN: 0,
        totalAmountPEN: 1500.0,
        items: [
          {
            itemId: 'item-arena',
            purchaseUnit: 'M3',
            conversionFactor: 1.0,
            purchaseQty: 30,
            unitPriceOriginal: 50.0,
          },
        ],
      };

      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-arena', sku: 'MAT-ARE-001', name: 'Arena Gruesa' },
      ]);

      const mockTx = {
        movement: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockImplementation((args) => ({ id: 'mov-5', ...args.data })),
        },
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-5', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'detail-5', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (callback) => {
        return callback(mockTx);
      });

      const result = await service.create(dto, 'user-admin');

      expect(result.id).toBe('purch-5');
      expect(result.hasIgv).toBe(false);
      expect(result.voucherType).toBe('RECIBO');
      expect(result.igvAmountPEN).toBe(0);
      expect(result.totalAmountPEN).toBe(1500.0);
      expect(result.details[0].unitCostBasePEN).toBe(50.0);
      expect(result.details[0].newWarehouseAverageCost).toBe(50.0);
    });
  });

  describe('Filtros avanzados en findAll() y Cuadro Comparativo de Precios', () => {
    it('debe filtrar compras por warehouseId, itemId e itemSearch en findAll', async () => {
      prisma.purchase.count.mockResolvedValue(1);
      prisma.purchase.findMany.mockResolvedValue([
        { id: 'purch-1', warehouseId: 'wh-obra', details: [] },
      ]);

      await service.findAll({
        warehouseId: 'wh-obra',
        itemId: 'item-cemento',
        itemSearch: 'cemento',
      });

      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            warehouseId: 'wh-obra',
            details: expect.objectContaining({
              some: expect.objectContaining({
                itemId: 'item-cemento',
                item: expect.objectContaining({
                  OR: [
                    { name: { contains: 'cemento', mode: 'insensitive' } },
                    { sku: { contains: 'cemento', mode: 'insensitive' } },
                  ],
                }),
              }),
            }),
          }),
        }),
      );
    });

    it('debe lanzar BadRequestException si getPriceComparison no recibe ni itemId ni search', async () => {
      await expect(service.getPriceComparison({})).rejects.toThrow(
        BadRequestException,
      );
    });

    it('debe lanzar NotFoundException si el insumo no existe en el catalogo', async () => {
      vi.spyOn(prisma.item, 'findUnique').mockResolvedValue(null);

      await expect(
        service.getPriceComparison({ itemId: 'item-inexistente' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe generar cuadro comparativo ordenado por unitCostWithIgvPEN ascendente con resumen estadistico', async () => {
      vi.spyOn(prisma.item, 'findUnique').mockResolvedValue({
        id: 'item-cemento',
        sku: 'CEM-01',
        name: 'Cemento Portland Tipo I',
        baseUnit: 'BOLSA',
        type: 'CONSUMABLE',
        isPerishable: true,
        category: null,
      } as any);

      prisma.stock = {
        findMany: vi.fn().mockResolvedValue([
          {
            physicalQty: 100,
            averageCost: 27.5,
            warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
          },
        ]),
      } as any;

      prisma.purchaseDetail = {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'pd-1',
            purchaseId: 'p-1',
            purchaseQty: 50,
            purchaseUnit: 'BOLSA',
            conversionFactor: 1,
            baseQty: 50,
            unitPriceOriginal: 26.0,
            unitCostBasePEN: 26.0,
            subtotalPEN: 1300,
            notes: 'Lote A vence 2026-12',
            purchase: {
              id: 'p-1',
              issueDate: new Date('2026-09-01'),
              invoiceSeries: 'F001-01',
              voucherType: 'FACTURA',
              hasIgv: true,
              currency: 'PEN',
              exchangeRate: 1,
              notes: 'Observacion general',
              supplierId: 'sup-1',
              supplier: {
                businessName: 'PROVEEDOR BARATO',
                taxId: '20100000001',
              },
              warehouseId: 'wh-1',
              warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
            },
          },
          {
            id: 'pd-2',
            purchaseId: 'p-2',
            purchaseQty: 100,
            purchaseUnit: 'BOLSA',
            conversionFactor: 1,
            baseQty: 100,
            unitPriceOriginal: 29.0,
            unitCostBasePEN: 29.0,
            subtotalPEN: 2900,
            notes: null,
            purchase: {
              id: 'p-2',
              issueDate: new Date('2026-09-10'),
              invoiceSeries: 'F001-02',
              voucherType: 'FACTURA',
              hasIgv: true,
              currency: 'PEN',
              exchangeRate: 1,
              notes: null,
              supplierId: 'sup-2',
              supplier: {
                businessName: 'PROVEEDOR CARO',
                taxId: '20100000002',
              },
              warehouseId: 'wh-1',
              warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
            },
          },
        ]),
      } as any;

      const result = await service.getPriceComparison({ itemId: 'item-cemento' });

      expect(result.item.sku).toBe('CEM-01');
      expect(result.summary.totalPurchasesCount).toBe(2);
      expect(result.summary.minUnitCostPEN).toBe(30.68);
      expect(result.summary.maxUnitCostPEN).toBe(34.22);
      expect(result.summary.bestSupplierName).toBe('PROVEEDOR BARATO');
      expect(result.summary.bestSupplierTaxId).toBe('20100000001');
      expect(result.summary.currentWeightedAverageCostPEN).toBe(27.5);
      expect(result.entries).toHaveLength(2);
      expect(result.entries[0].unitCostBasePEN).toBe(26.0);
      expect(result.entries[0].unitCostWithIgvPEN).toBe(30.68);
      expect(result.entries[0].totalPEN).toBe(1534);
      expect(result.entries[0].notes).toBe('Lote A vence 2026-12');
      expect(result.entries[1].unitCostBasePEN).toBe(29.0);
      expect(result.entries[1].unitCostWithIgvPEN).toBe(34.22);
      expect(result.entries[1].totalPEN).toBe(3422);
    });

    it('debe priorizar compra sin IGV cuando su desembolso total es menor que una compra gravada con IGV', async () => {
      vi.spyOn(prisma.item, 'findUnique').mockResolvedValue({
        id: 'item-cemento',
        sku: 'CEM-01',
        name: 'Cemento Portland Tipo I',
        baseUnit: 'BOLSA',
        type: 'CONSUMABLE',
        isPerishable: true,
        category: null,
      } as any);

      prisma.stock = {
        findMany: vi.fn().mockResolvedValue([
          {
            physicalQty: 100,
            averageCost: 26.0,
            warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
          },
        ]),
      } as any;

      prisma.purchaseDetail = {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'pd-igv',
            purchaseId: 'p-igv',
            purchaseQty: 50,
            purchaseUnit: 'BOLSA',
            conversionFactor: 1,
            baseQty: 50,
            unitPriceOriginal: 25.0,
            unitCostBasePEN: 25.0,
            subtotalPEN: 1250,
            notes: null,
            purchase: {
              id: 'p-igv',
              issueDate: new Date('2026-09-12'),
              invoiceSeries: 'F001-10',
              voucherType: 'FACTURA',
              hasIgv: true,
              currency: 'PEN',
              exchangeRate: 1,
              notes: null,
              supplierId: 'sup-igv',
              supplier: {
                businessName: 'PROVEEDOR CON IGV',
                taxId: '20100000010',
              },
              warehouseId: 'wh-1',
              warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
            },
          },
          {
            id: 'pd-sin-igv',
            purchaseId: 'p-sin-igv',
            purchaseQty: 50,
            purchaseUnit: 'BOLSA',
            conversionFactor: 1,
            baseQty: 50,
            unitPriceOriginal: 27.0,
            unitCostBasePEN: 27.0,
            subtotalPEN: 1350,
            notes: null,
            purchase: {
              id: 'p-sin-igv',
              issueDate: new Date('2026-09-10'),
              invoiceSeries: 'B001-05',
              voucherType: 'BOLETA',
              hasIgv: false,
              currency: 'PEN',
              exchangeRate: 1,
              notes: null,
              supplierId: 'sup-sin-igv',
              supplier: {
                businessName: 'PROVEEDOR SIN IGV',
                taxId: '10400000005',
              },
              warehouseId: 'wh-1',
              warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
            },
          },
        ]),
      } as any;

      const result = await service.getPriceComparison({ itemId: 'item-cemento' });

      expect(result.entries).toHaveLength(2);
      expect(result.entries[0].supplierName).toBe('PROVEEDOR SIN IGV');
      expect(result.entries[0].unitCostWithIgvPEN).toBe(27);
      expect(result.entries[0].totalPEN).toBe(1350);
      expect(result.entries[0].unitCostBasePEN).toBe(27);
      expect(result.entries[0].subtotalPEN).toBe(1350);

      expect(result.entries[1].supplierName).toBe('PROVEEDOR CON IGV');
      expect(result.entries[1].unitCostWithIgvPEN).toBe(29.5);
      expect(result.entries[1].totalPEN).toBe(1475);
      expect(result.entries[1].unitCostBasePEN).toBe(25);
      expect(result.entries[1].subtotalPEN).toBe(1250);

      expect(result.summary.bestSupplierName).toBe('PROVEEDOR SIN IGV');
      expect(result.summary.minUnitCostPEN).toBe(27);
      expect(result.summary.maxUnitCostPEN).toBe(29.5);
      expect(result.summary.currentWeightedAverageCostPEN).toBe(26.0);
    });

    it('debe ubicar las compras a costo cero al final sin alterar minUnitCostPEN ni bestSupplierName', async () => {
      vi.spyOn(prisma.item, 'findUnique').mockResolvedValue({
        id: 'item-cemento',
        sku: 'CEM-01',
        name: 'Cemento Portland Tipo I',
        baseUnit: 'BOLSA',
        type: 'CONSUMABLE',
        isPerishable: true,
        category: null,
      } as any);

      prisma.stock = {
        findMany: vi.fn().mockResolvedValue([
          {
            physicalQty: 150,
            averageCost: 26.0,
            warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
          },
        ]),
      } as any;

      prisma.purchaseDetail = {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'pd-cero',
            purchaseId: 'p-cero',
            purchaseQty: 50,
            purchaseUnit: 'BOLSA',
            conversionFactor: 1,
            baseQty: 50,
            unitPriceOriginal: 0,
            unitCostBasePEN: 0,
            subtotalPEN: 0,
            notes: null,
            purchase: {
              id: 'p-cero',
              issueDate: new Date('2026-09-15'),
              invoiceSeries: 'G001-01',
              voucherType: 'GUIA_REMISION',
              hasIgv: true,
              currency: 'PEN',
              exchangeRate: 1,
              notes: null,
              supplierId: 'sup-cero',
              supplier: {
                businessName: 'PROVEEDOR GUIA CERO',
                taxId: '20100000099',
              },
              warehouseId: 'wh-1',
              warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
            },
          },
          {
            id: 'pd-val',
            purchaseId: 'p-val',
            purchaseQty: 100,
            purchaseUnit: 'BOLSA',
            conversionFactor: 1,
            baseQty: 100,
            unitPriceOriginal: 25.0,
            unitCostBasePEN: 25.0,
            subtotalPEN: 2500,
            notes: null,
            purchase: {
              id: 'p-val',
              issueDate: new Date('2026-09-10'),
              invoiceSeries: 'F001-20',
              voucherType: 'FACTURA',
              hasIgv: true,
              currency: 'PEN',
              exchangeRate: 1,
              notes: null,
              supplierId: 'sup-val',
              supplier: {
                businessName: 'PROVEEDOR FORMAL',
                taxId: '20100000001',
              },
              warehouseId: 'wh-1',
              warehouse: { id: 'wh-1', name: 'Central', type: 'CENTRAL' },
            },
          },
        ]),
      } as any;

      const result = await service.getPriceComparison({ itemId: 'item-cemento' });

      expect(result.entries).toHaveLength(2);
      expect(result.entries[0].supplierName).toBe('PROVEEDOR FORMAL');
      expect(result.entries[0].unitCostWithIgvPEN).toBe(29.5);
      expect(result.entries[1].supplierName).toBe('PROVEEDOR GUIA CERO');
      expect(result.entries[1].unitCostWithIgvPEN).toBe(0);
      expect(result.entries[1].totalPEN).toBe(0);

      expect(result.summary.totalPurchasesCount).toBe(2);
      expect(result.summary.minUnitCostPEN).toBe(29.5);
      expect(result.summary.maxUnitCostPEN).toBe(29.5);
      expect(result.summary.bestSupplierName).toBe('PROVEEDOR FORMAL');
      expect(result.summary.bestSupplierTaxId).toBe('20100000001');
    });
  });

  describe('create - Compras con precio cero y rol WAREHOUSE_KEEPER', () => {
    it('debe rechazar registro si WAREHOUSE_KEEPER no tiene asignado el almacen destino', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-ajeno',
        isActive: true,
      });

      await expect(
        service.create(
          {
            supplierId: 'sup-1',
            warehouseId: 'wh-ajeno',
            invoiceSeries: 'G001-001',
            subtotalPEN: 0,
            totalAmountPEN: 0,
            hasIgv: false,
            issueDate: '2026-09-22T10:00:00.000Z',
            items: [],
          } as any,
          { id: 'user-keeper', role: Role.WAREHOUSE_KEEPER },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('debe preservar CPP previo cuando una compra ingresa a costo cero (guia de remision)', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', sku: 'CEM-01', name: 'Cemento', baseUnit: 'BOLSA' },
      ]);

      const mockTx = {
        purchase: {
          create: vi.fn().mockResolvedValue({
            id: 'purch-zero',
            voucherType: 'GUIA',
            hasIgv: false,
          }),
        },
        purchaseDetail: {
          create: vi.fn().mockResolvedValue({
            id: 'detail-zero',
            notes: null,
          }),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            physicalQty: 100,
            averageCost: 28.5,
          }),
          upsert: vi.fn().mockResolvedValue({}),
        },
        movement: {
          create: vi.fn().mockResolvedValue({
            id: 'mov-1',
            movementNumber: 'MOV-2026-00001',
          }),
        },
      };

      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.create(
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: 'GR-001',
          voucherType: 'GUIA',
          subtotalPEN: 0,
          totalAmountPEN: 0,
          hasIgv: false,
          issueDate: '2026-09-22T10:00:00.000Z',
          items: [
            {
              itemId: 'item-cemento',
              purchaseUnit: 'BOLSA',
              conversionFactor: 1,
              purchaseQty: 50,
              unitPriceOriginal: 0,
            },
          ],
        } as any,
        { id: 'user-keeper', role: Role.WAREHOUSE_KEEPER },
      );

      // Debe actualizar stock preservando averageCost en 28.5 (no diluido a 19.0)
      expect(mockTx.stock.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          update: expect.objectContaining({
            physicalQty: 150,
            averageCost: 28.5,
          }),
        }),
      );

      // Para WAREHOUSE_KEEPER no debe exponer newWarehouseAverageCost en details
      expect(result.details[0].newWarehouseAverageCost).toBeUndefined();
      expect(result.details[0].newWarehousePhysicalQty).toBe(150);
    });
  });

  describe('valuatePurchase', () => {
    it('debe lanzar NotFoundException si la compra no existe', async () => {
      prisma.purchase.findUnique.mockResolvedValue(null);

      await expect(
        service.valuatePurchase('p-inexistente', {
          subtotalPEN: 100,
          totalAmountPEN: 118,
          items: [{ detailId: 'd-1', unitPriceOriginal: 10 }],
        } as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe lanzar BadRequestException si la compra ya estaba completamente valorizada', async () => {
      prisma.purchase.findUnique.mockResolvedValue({
        id: 'p-1',
        totalAmountPEN: 118,
        details: [{ id: 'd-1', unitPriceOriginal: 10, subtotalPEN: 100 }],
      });

      await expect(
        service.valuatePurchase('p-1', {
          subtotalPEN: 100,
          totalAmountPEN: 118,
          items: [{ detailId: 'd-1', unitPriceOriginal: 10 }],
        } as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe valorizar compra pendiente y recalcular averageCost en Stock sin duplicar stock fisico', async () => {
      prisma.purchase.findUnique.mockResolvedValue({
        id: 'p-zero',
        invoiceSeries: 'GR-001',
        voucherType: 'GUIA',
        currency: Currency.PEN,
        exchangeRate: 1.0,
        hasIgv: false,
        subtotalPEN: 0,
        totalAmountPEN: 0,
        warehouseId: 'wh-central',
        details: [
          {
            id: 'd-zero',
            itemId: 'item-cemento',
            conversionFactor: 1,
            baseQty: 50,
            unitPriceOriginal: 0,
            subtotalPEN: 0,
          },
        ],
      });

      const mockTx = {
        purchase: {
          update: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue({
            id: 'p-zero',
            invoiceSeries: 'F001-00099',
            voucherType: 'FACTURA',
            totalAmountPEN: 1475,
            details: [
              {
                id: 'd-zero',
                unitPriceOriginal: 25,
                unitCostBasePEN: 25,
                subtotalPEN: 1250,
              },
            ],
          }),
        },
        purchaseDetail: {
          update: vi.fn().mockResolvedValue({}),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            physicalQty: 150, // 100 previas a 28.5 + 50 que entraron en costo 0
            averageCost: 28.5,
          }),
          update: vi.fn().mockResolvedValue({}),
        },
      };

      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.valuatePurchase('p-zero', {
        invoiceSeries: 'F001-00099',
        voucherType: 'FACTURA',
        hasIgv: true,
        subtotalPEN: 1250,
        igvAmountPEN: 225,
        totalAmountPEN: 1475,
        items: [
          {
            detailId: 'd-zero',
            unitPriceOriginal: 25,
          },
        ],
      });

      // Recalculo: (100 * 28.5 + 50 * 25) / 150 = (2850 + 1250) / 150 = 4100 / 150 = 27.3333
      expect(mockTx.stock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            averageCost: 27.3333,
          }),
        }),
      );
      expect(result.invoiceSeries).toBe('F001-00099');
    });
  });

  describe('revertPurchase, updateMetadata, replacePurchase y findAll includeReverted', () => {
    const basePurchase = {
      id: 'purch-rev-1',
      supplierId: 'sup-1',
      warehouseId: 'wh-central',
      invoiceSeries: 'F001-00100',
      voucherType: 'FACTURA',
      subtotalPEN: 1000,
      igvAmountPEN: 180,
      totalAmountPEN: 1180,
      isReverted: false,
      createdAt: new Date('2026-10-01T10:00:00Z'),
      details: [
        {
          id: 'det-1',
          itemId: 'item-cemento',
          baseQty: 50,
          unitCostBasePEN: 20,
          item: {
            id: 'item-cemento',
            sku: 'MAT-CEM-001',
            name: 'Cemento Portland',
          },
        },
      ],
    };

    it('revertPurchase debe recalcular CPP inverso, marcar isReverted = true y emitir REVERSAL_EXIT', async () => {
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(basePurchase),
          update: vi.fn().mockResolvedValue({
            ...basePurchase,
            isReverted: true,
            reversalReason: 'Factura duplicada',
          }),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            warehouseId: 'wh-central',
            itemId: 'item-cemento',
            physicalQty: 150, // 100 previas a 25.00 + 50 de compra a 20.00 -> CPP = 23.3333
            reservedQty: 0,
            loanedQty: 0,
            averageCost: 23.3333,
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        movement: {
          findFirst: vi.fn().mockResolvedValue({ id: 'mov-orig-1' }),
          update: vi.fn().mockResolvedValue({}),
          create: vi.fn().mockResolvedValue({
            id: 'mov-rev-exit-1',
            movementNumber: 'MOV-2026-00001',
            type: MovementType.REVERSAL_EXIT,
          }),
        },
      };

      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.revertPurchase(
        'purch-rev-1',
        { reversalReason: 'Factura duplicada' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.isReverted).toBe(true);
      expect(result.reversalMovement.type).toBe(MovementType.REVERSAL_EXIT);
      // (150 * 23.3333 - 50 * 20) / 100 = (3499.995 - 1000) / 100 = 25.00
      expect(mockTx.stock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            physicalQty: 100,
            averageCost: 25,
          }),
        }),
      );
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: MovementType.REVERSAL_EXIT,
            originWarehouseId: 'wh-central',
            reversesMovementId: 'mov-orig-1',
          }),
        }),
      );
    });

    it('revertPurchase debe lanzar BadRequestException si stock disponible es menor que baseQty', async () => {
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(basePurchase),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            physicalQty: 30,
            reservedQty: 0,
            loanedQty: 0,
            averageCost: 20,
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      await expect(
        service.revertPurchase(
          'purch-rev-1',
          { reversalReason: 'Anular ingreso' },
          { id: 'admin-1', role: Role.ADMIN },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('revertPurchase debe denegar acceso a WAREHOUSE_KEEPER de otro almacen', async () => {
      prisma.userWarehouse.findMany.mockResolvedValue([
        { warehouseId: 'wh-central' },
      ]);
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue({
            ...basePurchase,
            warehouseId: 'wh-otro',
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      await expect(
        service.revertPurchase(
          'purch-rev-1',
          { reversalReason: 'Anular ingreso' },
          { id: 'keeper-1', role: Role.WAREHOUSE_KEEPER },
        ),
      ).rejects.toThrow(ForbiddenException);
    });

    it('updateMetadata debe actualizar serie/notas y rechazar si compra ya esta revertida', async () => {
      prisma.purchase.findUnique.mockResolvedValueOnce({
        ...basePurchase,
        isReverted: true,
      });

      await expect(
        service.updateMetadata(
          'purch-rev-1',
          { notes: 'Nueva nota' },
          { id: 'admin-1', role: Role.ADMIN },
        ),
      ).rejects.toThrow(BadRequestException);

      prisma.purchase.findUnique.mockResolvedValueOnce(basePurchase);
      const mockTx = {
        purchase: {
          update: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue({
            ...basePurchase,
            invoiceSeries: 'F001-00999',
            notes: 'Nota corregida',
          }),
        },
        purchaseDetail: {
          update: vi.fn().mockResolvedValue({}),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const updated = await service.updateMetadata(
        'purch-rev-1',
        { invoiceSeries: 'F001-00999', notes: 'Nota corregida' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(updated?.invoiceSeries).toBe('F001-00999');
    });

    it('findAll con includeReverted = false debe filtrar isReverted: false', async () => {
      prisma.purchase.count.mockResolvedValue(0);
      prisma.purchase.findMany.mockResolvedValue([]);

      await service.findAll(
        { page: 1, limit: 10, includeReverted: false },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isReverted: false }),
        }),
      );
    });
  });

  describe('Fase B3: Servicios, Lotes, Descuentos y USD', () => {
    it('debe omitir Stock, CPP y Kardex cuando la compra contiene unicamente items SERVICE', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        {
          id: 'item-srv',
          sku: 'SER-0001',
          name: 'Flete de Transporte',
          baseUnit: 'GLB',
          type: ItemType.SERVICE,
          isActive: true,
        },
      ]);

      const mockTx = {
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-srv', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'det-srv', ...args.data })),
        },
        stock: {
          findUnique: vi.fn(),
          upsert: vi.fn(),
        },
        movement: {
          create: vi.fn(),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.create(
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: 'F001-00900',
          currency: Currency.PEN,
          exchangeRate: 1,
          hasIgv: true,
          issueDate: '2026-11-22T10:00:00.000Z',
          subtotalPEN: 500,
          igvAmountPEN: 90,
          totalAmountPEN: 590,
          items: [
            {
              itemId: 'item-srv',
              purchaseUnit: 'GLB',
              conversionFactor: 1,
              purchaseQty: 1,
              unitPriceOriginal: 500,
            },
          ],
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.subtotalPEN).toBe(500);
      expect(result.movementId).toBeNull();
      expect(mockTx.stock.upsert).not.toHaveBeenCalled();
      expect(mockTx.movement.create).not.toHaveBeenCalled();
    });

    it('debe omitir Stock, CPP y Kardex cuando la compra contiene unicamente items LABOR', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        {
          id: 'item-lab',
          sku: 'MDO-0001',
          name: 'Jornal Cuadrilla Encofrado',
          baseUnit: 'UND',
          type: ItemType.LABOR,
          isActive: true,
        },
      ]);

      const mockTx = {
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-lab', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'det-lab', ...args.data })),
        },
        stock: {
          findUnique: vi.fn(),
          upsert: vi.fn(),
        },
        movement: {
          create: vi.fn(),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.create(
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: 'E001-00045',
          currency: Currency.PEN,
          exchangeRate: 1,
          hasIgv: false,
          issueDate: '2026-12-06T10:00:00.000Z',
          subtotalPEN: 800,
          igvAmountPEN: 0,
          totalAmountPEN: 800,
          items: [
            {
              itemId: 'item-lab',
              purchaseUnit: 'UND',
              conversionFactor: 1,
              purchaseQty: 4,
              unitPriceOriginal: 200,
            },
          ],
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.subtotalPEN).toBe(800);
      expect(result.movementId).toBeNull();
      expect(result.details[0]?.itemType).toBe(ItemType.LABOR);
      expect(mockTx.stock.upsert).not.toHaveBeenCalled();
      expect(mockTx.movement.create).not.toHaveBeenCalled();
    });

    it('debe generar PURCHASE_ENTRY solo para bienes fisicos en compra mixta (consumible + servicio)', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        {
          id: 'item-cem',
          sku: 'MAT-0001',
          name: 'Cemento',
          baseUnit: 'BOLSA',
          type: ItemType.CONSUMABLE,
          isActive: true,
        },
        {
          id: 'item-srv',
          sku: 'SER-0001',
          name: 'Flete',
          baseUnit: 'GLB',
          type: ItemType.SERVICE,
          isActive: true,
        },
      ]);

      const mockTx = {
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-mix', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'det', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
        movement: {
          create: vi.fn().mockResolvedValue({
            id: 'mov-mix',
            movementNumber: 'MOV-2026-00010',
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.create(
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: 'F001-00901',
          currency: Currency.PEN,
          exchangeRate: 1,
          hasIgv: true,
          issueDate: '2026-11-22T10:00:00.000Z',
          subtotalPEN: 400,
          igvAmountPEN: 72,
          totalAmountPEN: 472,
          items: [
            {
              itemId: 'item-cem',
              purchaseUnit: 'BOLSA',
              conversionFactor: 1,
              purchaseQty: 10,
              unitPriceOriginal: 30,
              lotNumber: 'LOT-26-A',
              expirationDate: '2027-05-01T00:00:00.000Z',
            },
            {
              itemId: 'item-srv',
              purchaseUnit: 'GLB',
              conversionFactor: 1,
              purchaseQty: 1,
              unitPriceOriginal: 100,
            },
          ],
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.movementId).toBe('mov-mix');
      expect(mockTx.stock.upsert).toHaveBeenCalledTimes(1);
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            items: {
              create: [
                expect.objectContaining({
                  itemId: 'item-cem',
                  quantity: 10,
                  unitCostSnapshot: 30,
                }),
              ],
            },
          }),
        }),
      );
      expect(mockTx.purchaseDetail.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            itemId: 'item-cem',
            lotNumber: 'LOT-26-A',
          }),
        }),
      );
    });

    it('debe aplicar descuento porcentual y fijo en moneda original antes de calcular unitCostBasePEN y CPP', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        {
          id: 'item-cem',
          sku: 'MAT-0001',
          name: 'Cemento',
          baseUnit: 'BOLSA',
          type: ItemType.CONSUMABLE,
          isActive: true,
        },
        {
          id: 'item-adh',
          sku: 'MAT-0002',
          name: 'Aditivo',
          baseUnit: 'GLN',
          type: ItemType.CONSUMABLE,
          isActive: true,
        },
      ]);

      const mockTx = {
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-disc', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'det', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
        movement: {
          create: vi.fn().mockResolvedValue({
            id: 'mov-disc',
            movementNumber: 'MOV-2026-00011',
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      // Linea 1 USD: 10 * 100 USD = 1000 USD - 10% = 900 USD * 3.80 = 3420 PEN -> 342 PEN/u
      // Linea 2 USD: 5 * 50 USD = 250 USD - 50 USD fijo = 200 USD * 3.80 = 760 PEN -> 152 PEN/u
      const result = await service.create(
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: 'E001-00200',
          currency: Currency.USD,
          exchangeRate: 3.8,
          hasIgv: false,
          issueDate: '2026-11-22T10:00:00.000Z',
          subtotalPEN: 4180,
          igvAmountPEN: 0,
          totalAmountPEN: 4180,
          items: [
            {
              itemId: 'item-cem',
              purchaseUnit: 'BOLSA',
              conversionFactor: 1,
              purchaseQty: 10,
              unitPriceOriginal: 100,
              discountType: DiscountType.PERCENTAGE,
              discountValue: 10,
            },
            {
              itemId: 'item-adh',
              purchaseUnit: 'GLN',
              conversionFactor: 1,
              purchaseQty: 5,
              unitPriceOriginal: 50,
              discountType: DiscountType.FIXED,
              discountValue: 50,
            },
          ],
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.details[0].unitCostBasePEN).toBe(342);
      expect(result.details[0].discountAmountPEN).toBe(380);
      expect(result.details[0].newWarehouseAverageCost).toBe(342);
      expect(result.details[1].unitCostBasePEN).toBe(152);
      expect(result.details[1].discountAmountPEN).toBe(190);
      expect(result.details[1].newWarehouseAverageCost).toBe(152);
    });

    it('debe exigir exchangeRate > 0 cuando currency es USD', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });

      await expect(
        service.create(
          {
            supplierId: 'sup-1',
            warehouseId: 'wh-central',
            invoiceSeries: 'E001-00300',
            currency: Currency.USD,
            issueDate: '2026-11-22T10:00:00.000Z',
            subtotalPEN: 100,
            totalAmountPEN: 118,
            items: [
              {
                itemId: 'item-1',
                purchaseUnit: 'UND',
                purchaseQty: 1,
                unitPriceOriginal: 100,
              },
            ],
          },
          { id: 'admin-1', role: Role.ADMIN },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe rechazar descuento porcentual mayor a 100 o descuento fijo mayor al importe bruto', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-1', sku: 'MAT-0001', name: 'Cemento', baseUnit: 'BOLSA', type: ItemType.CONSUMABLE },
      ]);

      await expect(
        service.create(
          {
            supplierId: 'sup-1',
            warehouseId: 'wh-central',
            invoiceSeries: 'F001-00301',
            currency: Currency.PEN,
            exchangeRate: 1,
            hasIgv: false,
            issueDate: '2026-11-22T10:00:00.000Z',
            subtotalPEN: 0,
            totalAmountPEN: 0,
            items: [
              {
                itemId: 'item-1',
                purchaseUnit: 'BOLSA',
                purchaseQty: 1,
                unitPriceOriginal: 100,
                discountType: DiscountType.PERCENTAGE,
                discountValue: 120,
              },
            ],
          },
          { id: 'admin-1', role: Role.ADMIN },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Fase B4: Filtros voidFilter/onlyEdited, summary global e isEdited', () => {
    it('debe soportar voidFilter ACTIVE_ONLY, VOIDED_ONLY, onlyEdited y supplierId en findAll', async () => {
      prisma.purchase.count.mockResolvedValue(2);
      prisma.purchase.findMany.mockResolvedValue([]);
      prisma.purchase.aggregate?.mockResolvedValue({
        _sum: { subtotalPEN: 2000, igvAmountPEN: 360, totalAmountPEN: 2360 },
      });

      const res = await service.findAll(
        {
          page: 1,
          limit: 15,
          supplierId: 'sup-99',
          voidFilter: 'ALL',
          onlyEdited: true,
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            supplierId: 'sup-99',
            isEdited: true,
          }),
        }),
      );
      expect(prisma.purchase.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            supplierId: 'sup-99',
            isEdited: true,
            isReverted: false,
          }),
        }),
      );
      expect(res.summary).toEqual({
        totalCount: 2,
        totalSubtotalPEN: 2000,
        totalIgvPEN: 360,
        totalAmountPEN: 2360,
      });
    });

    it('debe devolver sumas monetarias en cero en summary cuando voidFilter es VOIDED_ONLY', async () => {
      prisma.purchase.count.mockResolvedValue(3);
      prisma.purchase.findMany.mockResolvedValue([]);

      const res = await service.findAll(
        { voidFilter: 'VOIDED_ONLY' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ isReverted: true }),
        }),
      );
      expect(res.summary).toEqual({
        totalCount: 3,
        totalSubtotalPEN: 0,
        totalIgvPEN: 0,
        totalAmountPEN: 0,
      });
    });

    it('debe marcar isEdited: true al actualizar metadatos de una compra', async () => {
      prisma.purchase.findUnique.mockResolvedValue({
        id: 'purch-edit-1',
        warehouseId: 'wh-central',
        isReverted: false,
        details: [],
      });
      const mockTx = {
        purchase: {
          update: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue({
            id: 'purch-edit-1',
            isEdited: true,
          }),
        },
        purchaseDetail: {
          update: vi.fn(),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.updateMetadata(
        'purch-edit-1',
        { notes: 'Correccion de serie' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(mockTx.purchase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isEdited: true,
          }),
        }),
      );
      expect(result?.isEdited).toBe(true);
    });

    it('debe marcar isEdited: true y conservar adjuntos al reemplazar compra', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        {
          id: 'item-1',
          sku: 'MAT-0001',
          name: 'Cemento',
          baseUnit: 'BOLSA',
          type: ItemType.CONSUMABLE,
          isActive: true,
        },
      ]);

      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'purch-old',
            warehouseId: 'wh-central',
            invoiceSeries: 'F001-01',
            voucherType: 'FACTURA',
            isReverted: false,
            createdAt: new Date(),
            details: [],
          }),
          update: vi.fn().mockResolvedValue({}),
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-new', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'det-new', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
        movement: {
          findFirst: vi.fn().mockResolvedValue(null),
          create: vi.fn().mockResolvedValue({ id: 'mov-new', movementNumber: 'MOV-2026-00020' }),
        },
        documentAttachment: {
          updateMany: vi.fn().mockResolvedValue({ count: 2 }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      await service.replacePurchase(
        'purch-old',
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: 'F001-01',
          currency: Currency.USD,
          exchangeRate: 3.75,
          hasIgv: true,
          issueDate: '2026-11-22T10:00:00.000Z',
          subtotalPEN: 375,
          igvAmountPEN: 67.5,
          totalAmountPEN: 442.5,
          reversalReason: 'Corregir tipo de cambio USD',
          items: [
            {
              itemId: 'item-1',
              purchaseUnit: 'BOLSA',
              conversionFactor: 1,
              purchaseQty: 10,
              unitPriceOriginal: 10,
            },
          ],
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(mockTx.purchase.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            isEdited: true,
          }),
        }),
      );
      expect(mockTx.documentAttachment.updateMany).toHaveBeenCalledWith({
        where: { purchaseId: 'purch-old' },
        data: { purchaseId: 'purch-new' },
      });
    });
  });

  describe('Fase B5: Paginacion estandarizada en compras', () => {
    it('debe convertir page y limit numericamente y calcular skip, take y meta.totalPages', async () => {
      prisma.purchase.count.mockResolvedValue(32);
      prisma.purchase.findMany.mockResolvedValue([]);
      prisma.purchase.aggregate?.mockResolvedValue({
        _sum: { subtotalPEN: 1000, igvAmountPEN: 180, totalAmountPEN: 1180 },
      });

      const res = await service.findAll(
        {
          page: '2' as unknown as number,
          limit: '15' as unknown as number,
          startDate: '2026-11-01',
          endDate: '2026-11-22',
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(prisma.purchase.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          skip: 15,
          take: 15,
          where: expect.objectContaining({
            issueDate: {
              gte: new Date('2026-11-01T00:00:00.000Z'),
              lte: new Date('2026-11-22T23:59:59.999Z'),
            },
          }),
        }),
      );
      expect(res.meta).toEqual({
        total: 32,
        page: 2,
        limit: 15,
        totalPages: 3,
      });
    });
  });

  describe('Fase B6: Serie de factura opcional en compras', () => {
    it('debe crear compra sin invoiceSeries persistiendo null y observacion de Kardex con (Sin serie)', async () => {
      prisma.supplier.findUnique.mockResolvedValue({ id: 'sup-1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.item.findMany.mockResolvedValue([
        {
          id: 'item-cem',
          sku: 'MAT-0001',
          name: 'Cemento',
          baseUnit: 'BOLSA',
          type: ItemType.CONSUMABLE,
          isActive: true,
        },
      ]);

      const mockTx = {
        purchase: {
          create: vi.fn().mockImplementation((args) => ({ id: 'purch-no-series', ...args.data })),
        },
        purchaseDetail: {
          create: vi.fn().mockImplementation((args) => ({ id: 'det-1', ...args.data })),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue(null),
          upsert: vi.fn().mockResolvedValue({}),
        },
        movement: {
          create: vi.fn().mockResolvedValue({
            id: 'mov-no-series',
            movementNumber: 'MOV-2026-00099',
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.create(
        {
          supplierId: 'sup-1',
          warehouseId: 'wh-central',
          invoiceSeries: '   ',
          voucherType: 'BOLETA',
          currency: Currency.PEN,
          exchangeRate: 1,
          hasIgv: false,
          issueDate: '2026-11-23T10:00:00.000Z',
          subtotalPEN: 100,
          totalAmountPEN: 100,
          items: [
            {
              itemId: 'item-cem',
              purchaseUnit: 'BOLSA',
              conversionFactor: 1,
              purchaseQty: 4,
              unitPriceOriginal: 25,
            },
          ],
        },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.invoiceSeries).toBeNull();
      expect(mockTx.purchase.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            invoiceSeries: null,
          }),
        }),
      );
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            observation: 'Ingreso por compra segun BOLETA (Sin serie)',
          }),
        }),
      );
    });

    it('debe permitir limpiar invoiceSeries a null en updateMetadata', async () => {
      prisma.purchase.findUnique.mockResolvedValue({
        id: 'purch-meta-1',
        warehouseId: 'wh-central',
        invoiceSeries: 'F001-00100',
        isReverted: false,
        details: [],
      });

      const mockTx = {
        purchase: {
          update: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue({
            id: 'purch-meta-1',
            invoiceSeries: null,
            isEdited: true,
          }),
        },
        purchaseDetail: {
          update: vi.fn(),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const updated = await service.updateMetadata(
        'purch-meta-1',
        { invoiceSeries: null },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(mockTx.purchase.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            invoiceSeries: null,
            isEdited: true,
          }),
        }),
      );
      expect(updated?.invoiceSeries).toBeNull();
    });

    it('debe valorizar una compra sin invoiceSeries buscando movimiento con (Sin serie) y acotado por createdAt', async () => {
      const createdAt = new Date('2026-11-23T12:00:00.000Z');
      prisma.purchase.findUnique.mockResolvedValue({
        id: 'p-zero-null',
        invoiceSeries: null,
        voucherType: 'GUIA',
        currency: Currency.PEN,
        exchangeRate: 1,
        hasIgv: false,
        subtotalPEN: 0,
        totalAmountPEN: 0,
        warehouseId: 'wh-central',
        createdAt,
        details: [
          {
            id: 'd-zero',
            itemId: 'item-cem',
            conversionFactor: 1,
            baseQty: 10,
            unitPriceOriginal: 0,
            subtotalPEN: 0,
          },
        ],
      });

      const mockTx = {
        purchase: {
          update: vi.fn().mockResolvedValue({}),
          findUnique: vi.fn().mockResolvedValue({
            id: 'p-zero-null',
            invoiceSeries: null,
            totalAmountPEN: 250,
            details: [],
          }),
        },
        purchaseDetail: {
          update: vi.fn().mockResolvedValue({}),
        },
        movement: {
          findFirst: vi.fn().mockResolvedValue({ id: 'mov-zero-1' }),
        },
        movementItem: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            physicalQty: 10,
            averageCost: 0,
          }),
          update: vi.fn().mockResolvedValue({}),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.valuatePurchase('p-zero-null', {
        invoiceSeries: null,
        subtotalPEN: 250,
        totalAmountPEN: 250,
        hasIgv: false,
        items: [{ detailId: 'd-zero', unitPriceOriginal: 25 }],
      });

      expect(mockTx.movement.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            observation: { startsWith: 'Ingreso por compra segun GUIA (Sin serie)' },
            createdAt: {
              gte: new Date(createdAt.getTime() - 5000),
              lte: new Date(createdAt.getTime() + 5000),
            },
          }),
        }),
      );
      expect(mockTx.movementItem.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { movementId: 'mov-zero-1', itemId: 'item-cem' },
        }),
      );
      expect(result?.invoiceSeries).toBeNull();
    });

    it('debe revertir una compra sin invoiceSeries usando etiqueta segura en REVERSAL_EXIT', async () => {
      const createdAt = new Date('2026-11-23T12:00:00.000Z');
      const purchaseNoSeries = {
        id: 'purch-rev-null',
        supplierId: 'sup-1',
        warehouseId: 'wh-central',
        invoiceSeries: null,
        voucherType: 'BOLETA',
        isReverted: false,
        createdAt,
        details: [
          {
            id: 'det-1',
            itemId: 'item-cem',
            baseQty: 5,
            unitCostBasePEN: 20,
            item: { id: 'item-cem', sku: 'MAT-001', name: 'Cemento', type: ItemType.CONSUMABLE },
          },
        ],
      };

      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(purchaseNoSeries),
          update: vi.fn().mockResolvedValue({
            ...purchaseNoSeries,
            isReverted: true,
          }),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            physicalQty: 5,
            reservedQty: 0,
            loanedQty: 0,
            averageCost: 20,
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        movement: {
          findFirst: vi.fn().mockResolvedValue({ id: 'mov-orig-null' }),
          update: vi.fn().mockResolvedValue({}),
          create: vi.fn().mockResolvedValue({
            id: 'mov-rev-null',
            movementNumber: 'MOV-2026-00100',
            type: MovementType.REVERSAL_EXIT,
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.revertPurchase(
        'purch-rev-null',
        { reversalReason: 'Compra anulada' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.isReverted).toBe(true);
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            observation: 'Anulacion de compra BOLETA (Sin serie): Compra anulada',
          }),
        }),
      );
    });
  });

  describe('Eliminacion fisica de compras (Exclusivo ADMIN)', () => {
    const activePurchase = {
      id: 'purch-del-1',
      supplierId: 'sup-1',
      warehouseId: 'wh-central',
      invoiceSeries: 'F001-00900',
      voucherType: 'FACTURA',
      totalAmountPEN: 1180,
      isReverted: false,
      createdAt: new Date('2026-10-15T10:00:00Z'),
      supplier: {
        id: 'sup-1',
        businessName: 'ACEROS AREQUIPA S.A.',
        taxId: '20100138112',
      },
      warehouse: { id: 'wh-central', name: 'Almacen Central' },
      details: [
        {
          id: 'det-del-1',
          itemId: 'item-cemento',
          baseQty: 50,
          unitCostBasePEN: 20,
          item: {
            id: 'item-cemento',
            sku: 'MAT-CEM-001',
            name: 'Cemento Portland',
            type: ItemType.CONSUMABLE,
          },
        },
      ],
      documents: [
        { id: 'doc-1', storedPath: 'purchases/2026/10/doc-1.pdf' },
        { id: 'doc-2', storedPath: 'purchases/2026/10/doc-2.webp' },
      ],
    };

    it('debe eliminar fisicamente una compra activa con bienes fisicos, revertir stock/CPP, marcar PURCHASE_ENTRY, emitir REVERSAL_EXIT y limpiar archivos', async () => {
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(activePurchase),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          delete: vi.fn().mockResolvedValue({ id: 'purch-del-1' }),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            warehouseId: 'wh-central',
            itemId: 'item-cemento',
            physicalQty: 150,
            reservedQty: 0,
            loanedQty: 0,
            averageCost: 23.3333,
          }),
          update: vi.fn().mockResolvedValue({}),
        },
        movement: {
          findFirst: vi.fn().mockResolvedValue({ id: 'mov-entry-del-1' }),
          update: vi.fn().mockResolvedValue({}),
          create: vi.fn().mockResolvedValue({
            id: 'mov-rev-del-1',
            movementNumber: 'MOV-2026-00001',
            type: MovementType.REVERSAL_EXIT,
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.deletePurchase(
        'purch-del-1',
        { deletionReason: 'Factura duplicada por error de digitacion' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result).toEqual({
        deleted: true,
        purchaseId: 'purch-del-1',
        wasAlreadyReverted: false,
        kardexMovement: {
          id: 'mov-rev-del-1',
          movementNumber: 'MOV-2026-00001',
          type: MovementType.REVERSAL_EXIT,
        },
        message:
          'Compra FACTURA F001-00900 eliminada fisicamente. Trazabilidad registrada en Kardex (MOV-2026-00001).',
      });
      expect(mockTx.stock.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            physicalQty: 100,
            averageCost: 25,
          }),
        }),
      );
      expect(mockTx.movement.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'mov-entry-del-1' },
          data: expect.objectContaining({
            isReverted: true,
            revertedById: 'admin-1',
            reversalReason: expect.stringContaining('[ELIMINACION FISICA DE COMPRA]'),
          }),
        }),
      );
      expect(mockTx.movement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: MovementType.REVERSAL_EXIT,
            originWarehouseId: 'wh-central',
            reversesMovementId: 'mov-entry-del-1',
            observation: expect.stringContaining('[ELIMINACION FISICA DE COMPRA]'),
            items: {
              create: [
                {
                  itemId: 'item-cemento',
                  quantity: 50,
                  unitCostSnapshot: 20,
                  totalCostSnapshot: 1000,
                },
              ],
            },
          }),
        }),
      );
      expect(mockTx.purchase.updateMany).toHaveBeenCalledWith({
        where: { replacedById: 'purch-del-1' },
        data: { replacedById: null },
      });
      expect(mockTx.purchase.delete).toHaveBeenCalledWith({
        where: { id: 'purch-del-1' },
      });
      expect(storageService.deleteFile).toHaveBeenCalledTimes(2);
      expect(storageService.deleteFile).toHaveBeenCalledWith('purchases/2026/10/doc-1.pdf');
      expect(storageService.deleteFile).toHaveBeenCalledWith('purchases/2026/10/doc-2.webp');
    });

    it('debe lanzar BadRequestException si una compra activa tiene stock libre insuficiente sin eliminar ni generar movimiento', async () => {
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(activePurchase),
          updateMany: vi.fn(),
          delete: vi.fn(),
        },
        stock: {
          findUnique: vi.fn().mockResolvedValue({
            id: 'st-1',
            physicalQty: 40,
            reservedQty: 10,
            loanedQty: 0,
            averageCost: 20,
          }),
          update: vi.fn(),
        },
        movement: {
          create: vi.fn(),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      await expect(
        service.deletePurchase(
          'purch-del-1',
          { deletionReason: 'Intento de eliminacion con stock comprometido' },
          { id: 'admin-1', role: Role.ADMIN },
        ),
      ).rejects.toThrow(BadRequestException);

      expect(mockTx.purchase.delete).not.toHaveBeenCalled();
      expect(mockTx.movement.create).not.toHaveBeenCalled();
      expect(storageService.deleteFile).not.toHaveBeenCalled();
    });

    it('debe eliminar fisicamente una compra ya anulada sin tocar Stock y emitiendo REVERSAL_EXIT de auditoria sin items', async () => {
      const revertedPurchase = {
        ...activePurchase,
        id: 'purch-del-rev',
        isReverted: true,
      };
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(revertedPurchase),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          delete: vi.fn().mockResolvedValue({ id: 'purch-del-rev' }),
        },
        stock: {
          update: vi.fn(),
        },
        movement: {
          update: vi.fn(),
          create: vi.fn().mockResolvedValue({
            id: 'mov-audit-rev-1',
            movementNumber: 'MOV-2026-00001',
            type: MovementType.REVERSAL_EXIT,
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.deletePurchase(
        'purch-del-rev',
        { deletionReason: 'Depuracion de compra previamente anulada' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.deleted).toBe(true);
      expect(result.wasAlreadyReverted).toBe(true);
      expect(mockTx.stock.update).not.toHaveBeenCalled();
      expect(mockTx.movement.update).not.toHaveBeenCalled();
      expect(mockTx.movement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: MovementType.REVERSAL_EXIT,
          originWarehouseId: 'wh-central',
          destWarehouseId: null,
          userId: 'admin-1',
          reversesMovementId: null,
          observation: expect.stringContaining('(Compra previamente anulada)'),
        }),
      });
      const createArg = mockTx.movement.create.mock.calls[0][0];
      expect(createArg.data.items).toBeUndefined();
      expect(mockTx.purchase.updateMany).toHaveBeenCalledWith({
        where: { replacedById: 'purch-del-rev' },
        data: { replacedById: null },
      });
      expect(mockTx.purchase.delete).toHaveBeenCalledWith({
        where: { id: 'purch-del-rev' },
      });
      expect(storageService.deleteFile).toHaveBeenCalledTimes(2);
    });

    it('debe eliminar fisicamente una compra solo SERVICE sin tocar Stock y emitiendo REVERSAL_EXIT de auditoria sin items', async () => {
      const servicePurchase = {
        ...activePurchase,
        id: 'purch-del-srv',
        documents: [],
        details: [
          {
            id: 'det-srv-1',
            itemId: 'item-srv',
            baseQty: 1,
            unitCostBasePEN: 500,
            item: {
              id: 'item-srv',
              sku: 'SER-0001',
              name: 'Flete de transporte',
              type: ItemType.SERVICE,
            },
          },
        ],
      };
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(servicePurchase),
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          delete: vi.fn().mockResolvedValue({ id: 'purch-del-srv' }),
        },
        stock: {
          update: vi.fn(),
        },
        movement: {
          create: vi.fn().mockResolvedValue({
            id: 'mov-audit-srv-1',
            movementNumber: 'MOV-2026-00001',
            type: MovementType.REVERSAL_EXIT,
          }),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      const result = await service.deletePurchase(
        'purch-del-srv',
        { deletionReason: 'Servicio facturado por error' },
        { id: 'admin-1', role: Role.ADMIN },
      );

      expect(result.deleted).toBe(true);
      expect(mockTx.stock.update).not.toHaveBeenCalled();
      expect(mockTx.movement.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: MovementType.REVERSAL_EXIT,
          reversesMovementId: null,
        }),
      });
      const createArg = mockTx.movement.create.mock.calls[0][0];
      expect(createArg.data.items).toBeUndefined();
      expect(mockTx.purchase.delete).toHaveBeenCalledWith({
        where: { id: 'purch-del-srv' },
      });
    });

    it('debe lanzar ForbiddenException si el rol es MODERATOR o WAREHOUSE_KEEPER', async () => {
      await expect(
        service.deletePurchase(
          'purch-del-1',
          { deletionReason: 'Intento no autorizado' },
          { id: 'mod-1', role: Role.MODERATOR },
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.deletePurchase(
          'purch-del-1',
          { deletionReason: 'Intento no autorizado' },
          { id: 'keeper-1', role: Role.WAREHOUSE_KEEPER },
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException si la compra no existe', async () => {
      const mockTx = {
        purchase: {
          findUnique: vi.fn().mockResolvedValue(null),
        },
      };
      prisma.$transaction.mockImplementation(async (cb) => cb(mockTx));

      await expect(
        service.deletePurchase(
          'purch-inexistente',
          { deletionReason: 'Compra inexistente' },
          { id: 'admin-1', role: Role.ADMIN },
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
