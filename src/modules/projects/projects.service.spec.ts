import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import {
  ProjectStatus,
  Role,
  WarehouseType,
  ItemType,
} from '@prisma/client';
import { ProjectsService } from './projects.service.js';
import { S10ParserService } from './s10-parser.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../documents/storage.service.js';

describe('ProjectsService', () => {
  let service: ProjectsService;
  let s10ParserService: S10ParserService;
  let prisma: {
    project: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    warehouse: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      findFirst: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    userWarehouse: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    projectRequirement: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
    item: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
    };
    itemAlias: {
      findMany: ReturnType<typeof vi.fn>;
    };
    stock: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    toolCustody: {
      count: ReturnType<typeof vi.fn>;
    };
    transfer: {
      count: ReturnType<typeof vi.fn>;
    };
    purchaseDetail: {
      findMany: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prisma = {
      project: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      warehouse: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        findFirst: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      userWarehouse: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      projectRequirement: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      item: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
      },
      itemAlias: {
        findMany: vi.fn(),
      },
      stock: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      toolCustody: {
        count: vi.fn(),
      },
      transfer: {
        count: vi.fn(),
      },
      purchaseDetail: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
    };

    s10ParserService = new S10ParserService();
    service = new ProjectsService(
      prisma as unknown as PrismaService,
      s10ParserService,
    );
  });

  it('debe estar definido', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('debe listar todas las obras si el usuario es ADMIN', async () => {
      prisma.project.findMany.mockResolvedValue([
        { id: 'p1', name: 'Obra 1', status: ProjectStatus.ACTIVE },
      ]);

      const result = await service.findAll({}, { id: 'admin1', role: Role.ADMIN });
      expect(result).toHaveLength(1);
      expect(prisma.project.findMany).toHaveBeenCalledWith({
        where: {},
        include: {
          warehouse: { select: { id: true, name: true, type: true, isActive: true } },
          _count: { select: { requirements: true } },
        },
        orderBy: { createdAt: 'desc' },
      });
    });

    it('debe restringir por almacenes asignados si es WAREHOUSE_KEEPER', async () => {
      prisma.userWarehouse.findMany.mockResolvedValue([{ warehouseId: 'wh-1' }]);
      prisma.project.findMany.mockResolvedValue([]);

      await service.findAll({}, { id: 'keeper1', role: Role.WAREHOUSE_KEEPER });
      expect(prisma.project.findMany).toHaveBeenCalledWith({
        where: {
          warehouse: {
            id: { in: ['wh-1'] },
          },
        },
        include: expect.any(Object),
        orderBy: { createdAt: 'desc' },
      });
    });
  });

  describe('findOne', () => {
    it('debe retornar detalle de proyecto para ADMIN', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        name: 'Obra 1',
        warehouse: { id: 'wh-1', name: 'Almacen Obra 1' },
        requirements: [],
      });

      const res = await service.findOne('p1', { id: 'admin1', role: Role.ADMIN });
      expect(res.id).toBe('p1');
    });

    it('debe lanzar NotFoundException si el proyecto no existe', async () => {
      prisma.project.findUnique.mockResolvedValue(null);
      await expect(
        service.findOne('p-none', { id: 'admin1', role: Role.ADMIN }),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe lanzar ForbiddenException si el almacenero no tiene acceso al almacen de la obra', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        name: 'Obra 1',
        warehouse: { id: 'wh-1' },
      });
      prisma.userWarehouse.findUnique.mockResolvedValue(null);

      await expect(
        service.findOne('p1', { id: 'k1', role: Role.WAREHOUSE_KEEPER }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('create', () => {
    it('debe lanzar ConflictException si el nombre del proyecto ya existe', async () => {
      prisma.project.findFirst.mockResolvedValue({ id: 'p1', name: 'Obra 1' });
      await expect(
        service.create({ name: 'Obra 1' }),
      ).rejects.toThrow(ConflictException);
    });

    it('debe crear el proyecto y su almacen temporal en transaccion atomica', async () => {
      prisma.project.findFirst.mockResolvedValue(null);
      prisma.warehouse.findFirst.mockResolvedValue(null);
      prisma.project.create.mockResolvedValue({
        id: 'p1',
        name: 'Obra Los Sauces',
        budgetCode: 'S10-01',
        status: ProjectStatus.PLANNING,
      });
      prisma.warehouse.create.mockResolvedValue({
        id: 'wh-site-1',
        name: 'Almacen Obra Los Sauces',
        type: WarehouseType.PROJECT_SITE,
        isTemporary: true,
        isActive: true,
        projectId: 'p1',
      });

      const result = await service.create({
        name: 'Obra Los Sauces',
        budgetCode: 'S10-01',
      });

      expect(result.id).toBe('p1');
      expect(result.warehouse.name).toBe('Almacen Obra Los Sauces');
      expect(prisma.warehouse.create).toHaveBeenCalledWith({
        data: {
          name: 'Almacen Obra Los Sauces',
          type: WarehouseType.PROJECT_SITE,
          isTemporary: true,
          isActive: true,
          projectId: 'p1',
        },
      });
    });
  });

  describe('ingestS10', () => {
    it('debe rechazar ingesta si la obra ya fue liquidada', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        status: ProjectStatus.LIQUIDATED,
      });

      await expect(
        service.ingestS10('p1', { resources: [] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe mapear insumos por alias, aplicar factor de conversion y reportar no mapeados', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        status: ProjectStatus.ACTIVE,
      });
      prisma.itemAlias.findMany.mockResolvedValue([
        {
          id: 'alias1',
          itemId: 'item-cemento',
          s10RawName: 'CEMENTO PORTLAND TIPO I',
          conversionFactor: 1.0,
        },
        {
          id: 'alias2',
          itemId: 'item-arena',
          s10RawName: 'ARENA GRUESA EN METROS',
          s10Code: '0205010002',
          conversionFactor: 1.25, // factor de conversion hacia baseUnit
        },
      ]);
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', name: 'Cemento Tipo I', sku: 'CEM-01' },
        { id: 'item-arena', name: 'Arena Gruesa', sku: 'ARE-01' },
      ]);
      prisma.projectRequirement.findUnique.mockResolvedValue(null);
      prisma.projectRequirement.create.mockResolvedValue({});

      const result = await service.ingestS10('p1', {
        resources: [
          // Partida de Mano de Obra: debe descartarse automaticamente
          { s10Code: '010101', s10RawName: 'OPERARIO', quantity: 100 },
          // Mapeado por alias 1 con precio unitario
          {
            s10Code: '020101',
            s10RawName: 'CEMENTO PORTLAND TIPO I',
            quantity: 50,
            unitPrice: 26.5,
          },
          // Mapeado por alias 2 con factor 1.25 (50 * 1.25 = 62.5) y sin precio
          {
            s10Code: '0205010002',
            s10RawName: 'ARENA GRUESA EN METROS',
            quantity: 50,
          },
          // No mapeado
          { s10Code: '020999', s10RawName: 'ADITIVO DESCONOCIDO S10', quantity: 10 },
        ],
      });

      expect(prisma.itemAlias.findMany).toHaveBeenCalledWith({
        where: { item: { isActive: true } },
        include: { item: true },
      });
      expect(result.mappedCount).toBe(2);
      expect(result.unmappedCount).toBe(1);
      expect(result.unmappedItems[0].s10RawName).toBe('ADITIVO DESCONOCIDO S10');
      expect(result.unmappedItems[0].suggestedType).toBe('CONSUMABLE');
      expect(result.requirementsCreatedOrUpdated).toBe(2);

      expect(prisma.projectRequirement.create).toHaveBeenCalledWith({
        data: {
          projectId: 'p1',
          itemId: 'item-cemento',
          requiredQty: 50,
          allocatedQty: 0,
          consumedQty: 0,
          s10UnitPrice: 26.5,
        },
      });

      expect(prisma.projectRequirement.create).toHaveBeenCalledWith({
        data: {
          projectId: 'p1',
          itemId: 'item-arena',
          requiredQty: 62.5,
          allocatedQty: 0,
          consumedQty: 0,
          s10UnitPrice: null,
        },
      });
    });

    it('debe ser idempotente al re-importar el mismo lote en modo REPLACE sin duplicar requiredQty', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        budgetCode: 'S10-01',
        status: ProjectStatus.ACTIVE,
      });
      prisma.itemAlias.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', name: 'Cemento Tipo I', sku: 'CEM-01' },
      ]);

      // Simular que el requerimiento ya existe previamente con 50 unidades requeridas
      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req-cemento-1',
        projectId: 'p1',
        itemId: 'item-cemento',
        requiredQty: 50,
        allocatedQty: 20,
        consumedQty: 10,
        s10UnitPrice: 26.5,
      });
      prisma.projectRequirement.update.mockResolvedValue({});

      // Re-importar el mismo archivo donde cemento tiene cantidad 50
      const result = await service.ingestS10('p1', {
        resources: [
          {
            s10Code: '0204010001',
            s10RawName: 'Cemento Tipo I',
            quantity: 50,
            unitPrice: 28.0,
          },
        ],
      });

      expect(result.mappedCount).toBe(1);
      expect(result.requirementsCreatedOrUpdated).toBe(1);

      // Debe actualizar sobrescribiendo con 50 (NO sumando a 100)
      expect(prisma.projectRequirement.update).toHaveBeenCalledWith({
        where: { id: 'req-cemento-1' },
        data: {
          requiredQty: 50,
          s10UnitPrice: 28.0,
        },
      });
    });

    it('debe acumular cantidades sobre requerimientos existentes si se envia mode ACCUMULATE', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        budgetCode: 'S10-01',
        status: ProjectStatus.ACTIVE,
      });
      prisma.itemAlias.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', name: 'Cemento Tipo I', sku: 'CEM-01' },
      ]);

      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req-cemento-1',
        projectId: 'p1',
        itemId: 'item-cemento',
        requiredQty: 50,
        allocatedQty: 0,
        consumedQty: 0,
        s10UnitPrice: 26.5,
      });
      prisma.projectRequirement.update.mockResolvedValue({});

      await service.ingestS10('p1', {
        mode: 'ACCUMULATE',
        resources: [
          {
            s10Code: '0204010001',
            s10RawName: 'Cemento Tipo I',
            quantity: 30,
            unitPrice: 26.5,
          },
        ],
      });

      // 50 existente + 30 nuevo = 80 acumulado
      expect(prisma.projectRequirement.update).toHaveBeenCalledWith({
        where: { id: 'req-cemento-1' },
        data: {
          requiredQty: 80,
          s10UnitPrice: 26.5,
        },
      });
    });

    it('debe lanzar BadRequestException con mensaje descriptivo si el nuevo requiredQty es menor que allocatedQty', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        budgetCode: 'S10-01',
        status: ProjectStatus.ACTIVE,
      });
      prisma.itemAlias.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([
        { id: 'item-cemento', name: 'Cemento Portland Tipo I', sku: 'CEM-001' },
      ]);

      // Requerimiento con 40 unidades reservadas fisicamente
      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req-cemento-1',
        projectId: 'p1',
        itemId: 'item-cemento',
        requiredQty: 100,
        allocatedQty: 40,
        consumedQty: 0,
        s10UnitPrice: 26.5,
      });

      // Se intenta reducir a 25 requeridos (menor que los 40 reservados)
      await expect(
        service.ingestS10('p1', {
          resources: [
            {
              s10Code: '0204010001',
              s10RawName: 'Cemento Portland Tipo I',
              quantity: 25,
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.ingestS10('p1', {
          resources: [
            {
              s10Code: '0204010001',
              s10RawName: 'Cemento Portland Tipo I',
              quantity: 25,
            },
          ],
        }),
      ).rejects.toThrow(
        /No se puede actualizar el requerimiento del insumo "Cemento Portland Tipo I" \(SKU: CEM-001\): la nueva cantidad requerida \(25\) es menor que el stock actualmente reservado en almacen central \(40\)/,
      );
    });

    it('debe clasificar suggestedType como ASSET_TOOL para insumos con prefijo 03 no mapeados', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        budgetCode: 'S10-01',
        status: ProjectStatus.ACTIVE,
      });
      prisma.itemAlias.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([]);

      const result = await service.ingestS10('p1', {
        resources: [
          {
            s10Code: '0301010099',
            s10RawName: 'ROTOMARTILLO INDUSTRIAL SDS MAX',
            quantity: 2,
          },
        ],
      });

      expect(result.unmappedCount).toBe(1);
      expect(result.unmappedItems[0].suggestedType).toBe('ASSET_TOOL');
    });
  });

  describe('importS10File', () => {
    it('debe rechazar si el archivo o buffer no esta presente', async () => {
      await expect(
        service.importS10File('p1', {} as { buffer?: Buffer }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe parsear el archivo y propagar budgetCode de la obra a ingestS10', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        budgetCode: null,
        status: ProjectStatus.ACTIVE,
      });
      prisma.itemAlias.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([]);

      const csvContent = [
        'Obra;0102003;MEJORAMIENTO DE TRANSITABILIDAD VIAL;0204010001;CEMENTO PORTLAND TIPO I;BOL;2500;26.50;66250.00',
      ].join('\n');
      const buffer = Buffer.from(csvContent, 'utf-8');

      const result = await service.importS10File('p1', { buffer, originalname: 'presupuesto.csv' });

      expect(result.s10ProjectCode).toBe('0102003');
      expect(result.s10ProjectName).toBe('MEJORAMIENTO DE TRANSITABILIDAD VIAL');
      expect(result.budgetSummary).toBeDefined();
      expect(result.budgetSummary.materialsTotal).toBe(66250.0);
      expect(prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p1' },
          data: expect.objectContaining({
            budgetCode: '0102003',
            s10MaterialsBudget: 66250.0,
          }),
        }),
      );
    });
  });

  describe('getGapAnalysis', () => {
    it('debe calcular correctamente porcentajes de cumplimiento, deficit de compra e indicadores de precios', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        name: 'Obra 1',
        s10TotalBudget: 150000.0,
        s10MaterialsBudget: 80000.0,
        s10EquipmentBudget: 20000.0,
        s10LaborBudget: 35000.0,
        s10SubcontractsBudget: 15000.0,
        warehouse: { id: 'wh-site-1', name: 'Almacen Obra 1' },
      });
      prisma.projectRequirement.findMany.mockResolvedValue([
        {
          id: 'req1',
          projectId: 'p1',
          itemId: 'item1',
          requiredQty: 2500,
          allocatedQty: 500,
          consumedQty: 1200,
          s10UnitPrice: 27.5,
          item: {
            id: 'item1',
            sku: 'CEM-01',
            name: 'Cemento',
            baseUnit: 'BOL',
            type: ItemType.CONSUMABLE,
          },
          project: { id: 'p1', name: 'Obra 1' },
        },
      ]);
      prisma.purchaseDetail.findMany.mockResolvedValue([
        { itemId: 'item1', unitCostBasePEN: 25.8 },
        { itemId: 'item1', unitCostBasePEN: 26.5 },
      ]);
      prisma.warehouse.findMany.mockResolvedValue([{ id: 'wh-central' }]);
      // Almacen Central tiene 1500 fisico y 500 reservado -> disponible = 1000, costo promedio 26.00
      prisma.stock.findMany.mockResolvedValue([
        {
          warehouseId: 'wh-central',
          itemId: 'item1',
          physicalQty: 1500,
          reservedQty: 500,
          averageCost: 26.0,
        },
      ]);

      const result = await service.getGapAnalysis('p1', { id: 'admin1', role: Role.ADMIN });
      expect(result.analysis).toHaveLength(1);
      expect(result.budgetSummary).toBeDefined();
      expect(result.budgetSummary.totalBudgetPEN).toBe(150000.0);
      expect(result.budgetSummary.materialsBudgetPEN).toBe(80000.0);
      expect(result.budgetSummary.equipmentBudgetPEN).toBe(20000.0);
      expect(result.budgetSummary.laborBudgetPEN).toBe(35000.0);
      expect(result.budgetSummary.subcontractsBudgetPEN).toBe(15000.0);
      expect(result.budgetSummary.totalRequiredItemsCount).toBe(1);
      expect(result.budgetSummary.totalDeficitEstimatedCostPEN).toBe(0);

      const row = result.analysis[0];

      // Requerido: 2500. Reservado: 500. Consumido: 1200. Pendiente: 2500 - 500 - 1200 = 800.
      expect(row.pendingToSupply).toBe('800.0000');
      // Cumplimiento: (500 + 1200) / 2500 = 68.0%
      expect(row.fulfillmentPercentage).toBe(68.0);
      // Disponible central: 1500 - 500 = 1000
      expect(row.centralAvailableStock).toBe('1000.0000');
      // Deficit: max(0, 800 - 1000) = 0
      expect(row.purchaseDeficit).toBe('0.0000');

      // Precios calculados
      expect(row.minHistoricalUnitCost).toBe('25.8000');
      expect(row.weightedAverageCost).toBe('26.0000');
      expect(row.s10BudgetUnitPrice).toBe('27.5000');
    });

    it('debe calcular totalDeficitEstimatedCostPEN cuando existe deficit de compra no cubierto por almacen central', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        name: 'Obra 2',
        warehouse: { id: 'wh-site-1', name: 'Almacen Obra 2' },
      });
      prisma.projectRequirement.findMany.mockResolvedValue([
        {
          id: 'req1',
          projectId: 'p1',
          itemId: 'item1',
          requiredQty: 100,
          allocatedQty: 0,
          consumedQty: 0,
          s10UnitPrice: 50.0,
          item: {
            id: 'item1',
            sku: 'TUB-01',
            name: 'Tuberia',
            baseUnit: 'M',
            type: ItemType.CONSUMABLE,
          },
          project: { id: 'p1', name: 'Obra 2' },
        },
      ]);
      prisma.warehouse.findMany.mockResolvedValue([{ id: 'wh-central' }]);
      // Central tiene 20 disponible. Pendiente 100 -> Deficit = 80.
      // Deficit cost = 80 * 50.0 = 4000.00
      prisma.stock.findMany.mockResolvedValue([
        {
          warehouseId: 'wh-central',
          itemId: 'item1',
          physicalQty: 20,
          reservedQty: 0,
          averageCost: 48.0,
        },
      ]);

      const result = await service.getGapAnalysis('p1', { id: 'admin1', role: Role.ADMIN });
      expect(result.budgetSummary.totalDeficitEstimatedCostPEN).toBe(4000.0);
      expect(result.analysis[0].purchaseDeficit).toBe('80.0000');
    });
  });

  describe('allocateStock', () => {
    it('debe fallar si el almacen no es de tipo CENTRAL', async () => {
      prisma.project.findUnique.mockResolvedValue({ id: 'p1', status: ProjectStatus.ACTIVE });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-site',
        type: WarehouseType.PROJECT_SITE,
        isActive: true,
      });

      await expect(
        service.allocateStock('p1', {
          centralWarehouseId: 'wh-site',
          itemId: 'item1',
          quantityToAllocate: 100,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe fallar si no hay suficiente stock disponible en Almacen Central', async () => {
      prisma.project.findUnique.mockResolvedValue({ id: 'p1', status: ProjectStatus.ACTIVE });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req1',
        allocatedQty: 0,
      });
      prisma.stock.findUnique.mockResolvedValue({
        physicalQty: 100,
        reservedQty: 80, // disponible = 20
      });

      await expect(
        service.allocateStock('p1', {
          centralWarehouseId: 'wh-central',
          itemId: 'item1',
          quantityToAllocate: 50, // pide 50 > 20 disponible
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe incrementar reservedQty en Central y allocatedQty en el proyecto', async () => {
      prisma.project.findUnique.mockResolvedValue({ id: 'p1', status: ProjectStatus.ACTIVE });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
        isActive: true,
      });
      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req1',
        allocatedQty: 100,
      });
      prisma.stock.findUnique.mockResolvedValue({
        physicalQty: 500,
        reservedQty: 100, // disponible = 400
      });

      const res = await service.allocateStock('p1', {
        centralWarehouseId: 'wh-central',
        itemId: 'item1',
        quantityToAllocate: 200,
      });

      expect(res.allocatedQty).toBe('300.0000');
      expect(prisma.stock.update).toHaveBeenCalledWith({
        where: {
          warehouseId_itemId: {
            warehouseId: 'wh-central',
            itemId: 'item1',
          },
        },
        data: { reservedQty: 300 },
      });
      expect(prisma.projectRequirement.update).toHaveBeenCalledWith({
        where: { id: 'req1' },
        data: { allocatedQty: 300 },
      });
    });
  });

  describe('releaseStock', () => {
    it('debe fallar si la cantidad a liberar supera la reserva asignada al proyecto', async () => {
      prisma.project.findUnique.mockResolvedValue({ id: 'p1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
      });
      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req1',
        allocatedQty: 50,
      });

      await expect(
        service.releaseStock('p1', {
          centralWarehouseId: 'wh-central',
          itemId: 'item1',
          quantityToRelease: 100, // pide 100 > 50
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('debe decrementar reservedQty en Central y allocatedQty en el proyecto', async () => {
      prisma.project.findUnique.mockResolvedValue({ id: 'p1' });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-central',
        type: WarehouseType.CENTRAL,
      });
      prisma.projectRequirement.findUnique.mockResolvedValue({
        id: 'req1',
        allocatedQty: 100,
      });
      prisma.stock.findUnique.mockResolvedValue({
        reservedQty: 150,
      });

      const res = await service.releaseStock('p1', {
        centralWarehouseId: 'wh-central',
        itemId: 'item1',
        quantityToRelease: 40,
      });

      expect(res.allocatedQty).toBe('60.0000');
      expect(res.releasedQty).toBe('40.0000');
      expect(prisma.stock.update).toHaveBeenCalledWith({
        where: {
          warehouseId_itemId: {
            warehouseId: 'wh-central',
            itemId: 'item1',
          },
        },
        data: { reservedQty: 110 },
      });
    });
  });

  describe('liquidate', () => {
    it('debe lanzar ConflictException si el proyecto ya estaba liquidado', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        status: ProjectStatus.LIQUIDATED,
      });
      await expect(service.liquidate('p1')).rejects.toThrow(ConflictException);
    });

    it('debe rechazar liquidacion si no cumple las 3 condiciones de consistencia', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        status: ProjectStatus.ACTIVE,
        warehouse: { id: 'wh-site' },
      });

      // 1. Stock fisico remanente: 15 unidades
      prisma.stock.findMany.mockResolvedValue([{ physicalQty: 15 }]);
      // 2. Herramientas prestadas sin retornar: 2 vales
      prisma.toolCustody.count.mockResolvedValue(2);
      // 3. Transferencias en transito: 1
      prisma.transfer.count.mockResolvedValue(1);

      let caughtError: unknown;
      try {
        await service.liquidate('p1');
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(BadRequestException);
      const res = (caughtError as BadRequestException).getResponse() as {
        message: string[];
      };
      expect(res.message).toHaveLength(3);
      expect(res.message[0]).toContain('15 unidades de stock fisico remanente');
      expect(res.message[1]).toContain('2 vales de herramientas pendientes');
      expect(res.message[2]).toContain('1 transferencias en transito');
    });

    it('debe liquidar la obra y desactivar el almacen si cumple las 3 condiciones', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        status: ProjectStatus.ACTIVE,
        warehouse: { id: 'wh-site', isActive: true },
      });

      // 1. Stock fisico cero
      prisma.stock.findMany.mockResolvedValue([]);
      // 2. Cero herramientas prestadas
      prisma.toolCustody.count.mockResolvedValue(0);
      // 3. Cero transferencias en transito
      prisma.transfer.count.mockResolvedValue(0);

      prisma.project.update.mockResolvedValue({
        id: 'p1',
        name: 'Obra Liquidada',
        status: ProjectStatus.LIQUIDATED,
      });
      prisma.warehouse.update.mockResolvedValue({
        id: 'wh-site',
        isActive: false,
      });

      const res = await service.liquidate('p1', {
        liquidationNotes: 'Obra concluida formalmente',
      });

      expect(res.status).toBe(ProjectStatus.LIQUIDATED);
      expect(res.warehouseDeactivated?.isActive).toBe(false);
      expect(prisma.warehouse.update).toHaveBeenCalledWith({
        where: { id: 'wh-site' },
        data: { isActive: false },
      });
    });
  });

  describe('getGapAnalysis - exclusion de compras anuladas', () => {
    it('debe consultar historial de precios excluyendo compras con isReverted = true', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        name: 'Obra Filtros',
        warehouse: { id: 'wh-site-1', name: 'Almacen Obra' },
      });
      prisma.projectRequirement.findMany.mockResolvedValue([
        {
          id: 'req1',
          projectId: 'p1',
          itemId: 'item1',
          requiredQty: 100,
          allocatedQty: 0,
          consumedQty: 0,
          s10UnitPrice: 30,
          item: {
            id: 'item1',
            sku: 'CEM-01',
            name: 'Cemento',
            baseUnit: 'BOL',
            type: ItemType.CONSUMABLE,
          },
          project: { id: 'p1', name: 'Obra Filtros' },
        },
      ]);
      prisma.warehouse.findMany.mockResolvedValue([{ id: 'wh-central' }]);
      prisma.stock.findMany.mockResolvedValue([]);
      prisma.purchaseDetail.findMany.mockResolvedValue([]);

      await service.getGapAnalysis('p1', { id: 'admin1', role: Role.ADMIN });

      expect(prisma.purchaseDetail.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            purchase: { isReverted: false },
          }),
        }),
      );
    });
  });

  describe('Fase B6: Asignacion y cambio de almacenes existentes en Proyectos', () => {
    it('debe vincular un almacen PROJECT_SITE disponible al crear un proyecto', async () => {
      prisma.project.findFirst.mockResolvedValue(null);
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-free-1',
        name: 'Caseta Norte',
        type: WarehouseType.PROJECT_SITE,
        isActive: true,
        projectId: null,
      });
      prisma.project.create.mockResolvedValue({
        id: 'proj-new-1',
        name: 'Obra Norte',
        status: ProjectStatus.PLANNING,
      });
      prisma.warehouse.update.mockResolvedValue({
        id: 'wh-free-1',
        name: 'Caseta Norte',
        projectId: 'proj-new-1',
      });

      const res = await service.create({
        name: 'Obra Norte',
        warehouseId: 'wh-free-1',
      });

      expect(res.warehouse.id).toBe('wh-free-1');
      expect(prisma.warehouse.create).not.toHaveBeenCalled();
      expect(prisma.warehouse.update).toHaveBeenCalledWith({
        where: { id: 'wh-free-1' },
        data: { projectId: 'proj-new-1' },
      });
    });

    it('debe rechazar con ConflictException al crear proyecto con almacen ya asignado', async () => {
      prisma.project.findFirst.mockResolvedValue(null);
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-busy',
        name: 'Caseta Ocupada',
        type: WarehouseType.PROJECT_SITE,
        isActive: true,
        projectId: 'otro-proyecto',
      });

      await expect(
        service.create({ name: 'Obra Nueva', warehouseId: 'wh-busy' }),
      ).rejects.toThrow(ConflictException);
    });

    it('debe rechazar cambio de almacen con ConflictException (409) si el almacen anterior tiene stock o custodias o transferencias activas', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'proj-1',
        name: 'Obra 1',
        warehouse: { id: 'wh-old', name: 'Almacen Viejo' },
      });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-new',
        name: 'Almacen Nuevo',
        type: WarehouseType.PROJECT_SITE,
        isActive: true,
        projectId: null,
      });

      // Caso 1: Stock fisico > 0
      prisma.stock.findMany.mockResolvedValueOnce([{ physicalQty: 5, reservedQty: 0 }]);
      await expect(
        service.update('proj-1', { warehouseId: 'wh-new' }),
      ).rejects.toThrow(ConflictException);

      // Caso 2: Custodia abierta
      prisma.stock.findMany.mockResolvedValueOnce([{ physicalQty: 0, reservedQty: 0 }]);
      prisma.toolCustody.count.mockResolvedValueOnce(1);
      await expect(
        service.update('proj-1', { warehouseId: 'wh-new' }),
      ).rejects.toThrow(ConflictException);

      // Caso 3: Transferencia pendiente / en transito
      prisma.stock.findMany.mockResolvedValueOnce([]);
      prisma.toolCustody.count.mockResolvedValueOnce(0);
      prisma.transfer.count.mockResolvedValueOnce(1);
      await expect(
        service.update('proj-1', { warehouseId: 'wh-new' }),
      ).rejects.toThrow(ConflictException);
    });

    it('debe desvincular el almacen anterior y vincular el nuevo si pasa validaciones de integridad', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'proj-1',
        name: 'Obra 1',
        warehouse: { id: 'wh-old', name: 'Almacen Viejo' },
      });
      prisma.warehouse.findUnique.mockResolvedValue({
        id: 'wh-new',
        name: 'Almacen Nuevo',
        type: WarehouseType.PROJECT_SITE,
        isActive: true,
        projectId: null,
      });
      prisma.stock.findMany.mockResolvedValue([{ physicalQty: 0, reservedQty: 0 }]);
      prisma.toolCustody.count.mockResolvedValue(0);
      prisma.transfer.count.mockResolvedValue(0);
      prisma.warehouse.update.mockResolvedValue({});
      prisma.project.update.mockResolvedValue({
        id: 'proj-1',
        name: 'Obra 1',
        warehouse: { id: 'wh-new', name: 'Almacen Nuevo' },
      });

      const res = await service.update('proj-1', { warehouseId: 'wh-new' });

      expect(prisma.warehouse.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'wh-old' },
        data: { projectId: null },
      });
      expect(prisma.warehouse.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'wh-new' },
        data: { projectId: 'proj-1' },
      });
      expect(res.warehouse?.id).toBe('wh-new');
    });
  });

  describe('Fase B7: Persistencia CSV S10 y Matriz de Brechas editable', () => {
    it('debe persistir archivo CSV S10 via StorageService y eliminar el anterior si existia', async () => {
      const storageMock = {
        saveS10File: vi.fn().mockResolvedValue({
          storedPath: 's10/s10-p1-new.csv',
          mimeType: 'text/csv',
          fileSizeBytes: 120,
        }),
        deleteFile: vi.fn().mockResolvedValue(undefined),
        getFileStream: vi.fn(),
      } as unknown as StorageService;

      const serviceWithStorage = new ProjectsService(
        prisma as unknown as PrismaService,
        s10ParserService,
        storageMock,
      );

      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        budgetCode: null,
        status: ProjectStatus.ACTIVE,
        s10FilePath: 's10/s10-p1-old.csv',
      });
      prisma.itemAlias.findMany.mockResolvedValue([]);
      prisma.item.findMany.mockResolvedValue([]);
      prisma.project.update.mockResolvedValue({});

      const csvContent =
        'Obra;0102003;OBRA TEST;0204010001;CEMENTO;BOL;100;25.00;2500.00\n';
      const result = await serviceWithStorage.importS10File('p1', {
        buffer: Buffer.from(csvContent, 'utf-8'),
        originalname: 'presupuesto-v2.csv',
      });

      expect(storageMock.saveS10File).toHaveBeenCalled();
      expect(storageMock.deleteFile).toHaveBeenCalledWith('s10/s10-p1-old.csv');
      expect(result.s10FileName).toBe('presupuesto-v2.csv');
      expect(prisma.project.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'p1' },
          data: expect.objectContaining({
            s10FilePath: 's10/s10-p1-new.csv',
            s10FileName: 'presupuesto-v2.csv',
          }),
        }),
      );
    });

    it('debe descargar y eliminar el archivo S10 guardado en el proyecto', async () => {
      const mockStream = { pipe: vi.fn() };
      const storageMock = {
        getFileStream: vi.fn().mockReturnValue({ stream: mockStream }),
        deleteFile: vi.fn().mockResolvedValue(undefined),
      } as unknown as StorageService;

      const serviceWithStorage = new ProjectsService(
        prisma as unknown as PrismaService,
        s10ParserService,
        storageMock,
      );

      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        s10FilePath: 's10/s10-p1.csv',
        s10FileName: 'obra.csv',
      });

      const downloadRes = await serviceWithStorage.getS10FileStream('p1', {
        id: 'admin-1',
        role: Role.ADMIN,
      });
      expect(downloadRes.fileName).toBe('obra.csv');
      expect(downloadRes.stream).toBe(mockStream);

      const deleteRes = await serviceWithStorage.deleteS10File('p1');
      expect(storageMock.deleteFile).toHaveBeenCalledWith('s10/s10-p1.csv');
      expect(prisma.project.update).toHaveBeenCalledWith({
        where: { id: 'p1' },
        data: { s10FilePath: null, s10FileName: null, s10UploadedAt: null },
      });
      expect(deleteRes.deleted).toBe(true);
    });

    it('debe agregar, editar y eliminar requerimientos validando reservas y consumos', async () => {
      prisma.project.findUnique.mockResolvedValue({
        id: 'p1',
        status: ProjectStatus.ACTIVE,
      });
      prisma.item.findUnique.mockResolvedValue({
        id: 'item-1',
        sku: 'MAT-01',
        name: 'Cemento',
        isActive: true,
      });
      prisma.projectRequirement.findUnique.mockResolvedValueOnce(null);
      prisma.projectRequirement.create.mockResolvedValue({
        id: 'req-1',
        projectId: 'p1',
        itemId: 'item-1',
        requiredQty: 50,
        s10UnitPrice: 28,
      });

      const created = await service.addRequirement('p1', {
        itemId: 'item-1',
        requiredQty: 50,
        s10UnitPrice: 28,
      });
      expect(created.id).toBe('req-1');

      // Editar requiredQty menor a allocatedQty debe fallar
      prisma.projectRequirement.findUnique.mockResolvedValueOnce({
        id: 'req-1',
        projectId: 'p1',
        itemId: 'item-1',
        requiredQty: 50,
        allocatedQty: 30,
        consumedQty: 0,
      });
      await expect(
        service.updateRequirement('p1', 'req-1', { requiredQty: 20 }),
      ).rejects.toThrow(BadRequestException);

      // Reasignar itemId cuando allocatedQty > 0 debe fallar
      prisma.projectRequirement.findUnique.mockResolvedValueOnce({
        id: 'req-1',
        projectId: 'p1',
        itemId: 'item-1',
        requiredQty: 50,
        allocatedQty: 10,
        consumedQty: 0,
      });
      await expect(
        service.updateRequirement('p1', 'req-1', { itemId: 'item-2' }),
      ).rejects.toThrow(BadRequestException);

      // Eliminar cuando consumedQty > 0 debe fallar
      prisma.projectRequirement.findUnique.mockResolvedValueOnce({
        id: 'req-1',
        projectId: 'p1',
        itemId: 'item-1',
        allocatedQty: 0,
        consumedQty: 5,
      });
      await expect(
        service.deleteRequirement('p1', 'req-1'),
      ).rejects.toThrow(BadRequestException);

      // Eliminar limpio debe funcionar
      prisma.projectRequirement.findUnique.mockResolvedValueOnce({
        id: 'req-1',
        projectId: 'p1',
        itemId: 'item-1',
        allocatedQty: 0,
        consumedQty: 0,
      });
      prisma.projectRequirement.delete.mockResolvedValue({ id: 'req-1' });
      const deleted = await service.deleteRequirement('p1', 'req-1');
      expect(deleted.deleted).toBe(true);
    });
  });
});
