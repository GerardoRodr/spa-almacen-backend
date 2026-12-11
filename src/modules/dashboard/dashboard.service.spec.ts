import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { ItemType, WarehouseType } from '@prisma/client';
import { DashboardService } from './dashboard.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

describe('DashboardService', () => {
  let service: DashboardService;
  let prisma: PrismaService;

  beforeEach(() => {
    prisma = {
      warehouse: {
        findUnique: vi.fn(),
      },
      stock: {
        findMany: vi.fn(),
      },
      toolCustody: {
        count: vi.fn(),
      },
      purchase: {
        aggregate: vi.fn(),
      },
      item: {
        findMany: vi.fn(),
      },
      projectRequirement: {
        findMany: vi.fn(),
      },
      $queryRaw: vi.fn(),
    } as unknown as PrismaService;

    service = new DashboardService(prisma);
  });

  describe('getMetrics', () => {
    it('debe calcular metricas consolidadas separando inversion patrimonial de compras activas', async () => {
      vi.spyOn(prisma, '$queryRaw')
        .mockResolvedValueOnce([
          {
            totalValuation: 154500,
            toolsValuation: 152500,
            totalActiveSkus: 3,
          },
        ])
        .mockResolvedValueOnce([
          {
            criticalCount: 0,
          },
        ]);
      vi.spyOn(prisma.toolCustody, 'count').mockResolvedValue(4);
      const aggregateSpy = vi
        .spyOn(prisma.purchase, 'aggregate')
        .mockResolvedValue({
          _sum: { totalAmountPEN: 2360.5 },
        } as any);

      const metrics = await service.getMetrics('ALL');

      expect(aggregateSpy).toHaveBeenCalledWith({
        where: { isReverted: false },
        _sum: { totalAmountPEN: true },
      });

      // 3 SKUs unicos activos
      expect(metrics.totalActiveSkus).toBe(3);

      // Valorizacion total de inventario: (100*20) + (5*500) + (1*150000) = 2000 + 2500 + 150000 = 154500
      expect(metrics.inventoryValuationPEN).toBe(154500);

      // Total de compras activas con IGV (distinto de inventoryValuationPEN - toolsInvestmentPEN = 2000)
      expect(metrics.suppliesValuationPEN).toBe(2360.5);

      // Inversion patrimonial (TOOL + MACHINERY): 2500 + 150000 = 152500 (el cemento no se suma)
      expect(metrics.toolsInvestmentPEN).toBe(152500);

      // Herramientas en campo
      expect(metrics.toolsInField).toBe(4);

      // Metadatos consolidados
      expect(metrics.warehouseId).toBe('ALL');
      expect(metrics.warehouseName).toBe('Consolidado General (Todas las Sedes)');
      expect(metrics.warehouseType).toBe('CONSOLIDATED');
    });

    it('debe filtrar metricas por un almacen especifico', async () => {
      vi.spyOn(prisma.warehouse, 'findUnique').mockResolvedValue({
        id: 'wh-1',
        name: 'Almacen Obra San Isidro',
        type: WarehouseType.PROJECT_SITE,
      } as any);

      vi.spyOn(prisma, '$queryRaw')
        .mockResolvedValueOnce([
          {
            totalValuation: 600,
            toolsValuation: 600,
            totalActiveSkus: 1,
          },
        ])
        .mockResolvedValueOnce([
          {
            criticalCount: 1,
          },
        ]);
      vi.spyOn(prisma.toolCustody, 'count').mockResolvedValue(1);
      const aggregateSpy = vi
        .spyOn(prisma.purchase, 'aggregate')
        .mockResolvedValue({
          _sum: { totalAmountPEN: 1180.25 },
        } as any);

      const metrics = await service.getMetrics('wh-1');

      expect(aggregateSpy).toHaveBeenCalledWith({
        where: { isReverted: false, warehouseId: 'wh-1' },
        _sum: { totalAmountPEN: true },
      });
      expect(metrics.warehouseId).toBe('wh-1');
      expect(metrics.warehouseName).toBe('Almacen Obra San Isidro');
      expect(metrics.warehouseType).toBe(WarehouseType.PROJECT_SITE);
      expect(metrics.totalActiveSkus).toBe(1);
      expect(metrics.inventoryValuationPEN).toBe(600);
      expect(metrics.suppliesValuationPEN).toBe(1180.25);
      expect(metrics.toolsInvestmentPEN).toBe(600);
      expect(metrics.criticalItemsCount).toBe(1);
    });

    it('debe retornar 0 en suppliesValuationPEN cuando no existen compras activas', async () => {
      vi.spyOn(prisma, '$queryRaw')
        .mockResolvedValueOnce([
          {
            totalValuation: 500,
            toolsValuation: 500,
            totalActiveSkus: 1,
          },
        ])
        .mockResolvedValueOnce([
          {
            criticalCount: 0,
          },
        ]);
      vi.spyOn(prisma.toolCustody, 'count').mockResolvedValue(0);
      vi.spyOn(prisma.purchase, 'aggregate').mockResolvedValue({
        _sum: { totalAmountPEN: null },
      } as any);

      const metrics = await service.getMetrics('ALL');

      expect(metrics.suppliesValuationPEN).toBe(0);
    });

    it('debe lanzar NotFoundException si el almacen solicitado no existe', async () => {
      vi.spyOn(prisma.warehouse, 'findUnique').mockResolvedValue(null);

      await expect(service.getMetrics('wh-inexistente')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getStockComparison', () => {
    it('debe comparar existencias entre Central y Obra ordenadas por volumen', async () => {
      vi.spyOn(prisma, '$queryRaw').mockResolvedValueOnce([
        {
          itemId: 'item-1',
          sku: 'CEM-01',
          name: 'Cemento',
          baseUnit: 'BOLSA',
          centralQty: 200,
          projectsQty: 50,
        },
      ]);

      const result = await service.getStockComparison();

      expect(result.length).toBe(1);
      expect(result[0].sku).toBe('CEM-01');
      expect(result[0].centralQty).toBe(200);
      expect(result[0].projectsQty).toBe(50);
    });
  });

  describe('getUrgentReplenishments', () => {
    it('debe listar insumos con deficit respecto al umbral minimo', async () => {
      const findManySpy = vi.spyOn(prisma.stock, 'findMany').mockResolvedValue([
        {
          id: 'stock-1',
          warehouseId: 'wh-1',
          itemId: 'item-1',
          physicalQty: 3,
          warehouse: { id: 'wh-1', name: 'Almacen Obra' },
          item: {
            id: 'item-1',
            sku: 'CLA-01',
            name: 'Clavos 3"',
            baseUnit: 'KG',
            type: ItemType.CONSUMABLE,
            minStockAlert: 10,
          },
        },
      ] as any);

      const result = await service.getUrgentReplenishments('wh-1');

      expect(findManySpy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            warehouseId: 'wh-1',
            item: {
              isActive: true,
              type: { notIn: [ItemType.SERVICE, ItemType.LABOR] },
            },
          },
        }),
      );
      expect(result.length).toBe(1);
      expect(result[0].sku).toBe('CLA-01');
      expect(result[0].deficitQty).toBe(7); // 10 - 3 = 7
    });
  });

  describe('getLogicalReservations', () => {
    it('debe listar reservas logicas de proyectos activos', async () => {
      vi.spyOn(prisma.projectRequirement, 'findMany').mockResolvedValue([
        {
          projectId: 'p-1',
          itemId: 'it-1',
          allocatedQty: 150,
          requiredQty: 500,
          project: { id: 'p-1', name: 'Torre San Isidro' },
          item: { id: 'it-1', sku: 'ACE-01', name: 'Acero Corrugado', baseUnit: 'VARILLA' },
        },
      ] as any);

      const result = await service.getLogicalReservations();

      expect(result.length).toBe(1);
      expect(result[0].projectName).toBe('Torre San Isidro');
      expect(result[0].allocatedQty).toBe(150);
      expect(result[0].requiredQty).toBe(500);
    });
  });

  describe('getTransferSummary', () => {
    it('debe consolidar montos y rutas de transferencias entre almacenes en modo ALL', async () => {
      vi.spyOn(prisma, '$queryRaw').mockResolvedValueOnce([
        {
          originWarehouseId: 'wh-central',
          originWarehouseName: 'Almacen Central',
          originWarehouseType: 'CENTRAL',
          destWarehouseId: 'wh-obra-1',
          destWarehouseName: 'Obra Torre',
          destWarehouseType: 'PROJECT_SITE',
          transferCount: 3,
          completedCount: 2,
          inTransitCount: 1,
          totalAmountPEN: 12500.5,
          completedAmountPEN: 8000,
          inTransitAmountPEN: 4300.5,
          discrepancyAmountPEN: 200,
          lastDispatchedAt: new Date('2026-12-10T10:00:00Z'),
        },
        {
          originWarehouseId: 'wh-obra-1',
          originWarehouseName: 'Obra Torre',
          originWarehouseType: 'PROJECT_SITE',
          destWarehouseId: 'wh-obra-2',
          destWarehouseName: 'Obra Puente',
          destWarehouseType: 'PROJECT_SITE',
          transferCount: 1,
          completedCount: 1,
          inTransitCount: 0,
          totalAmountPEN: 1500,
          completedAmountPEN: 1500,
          inTransitAmountPEN: 0,
          discrepancyAmountPEN: 0,
          lastDispatchedAt: new Date('2026-12-09T15:00:00Z'),
        },
      ]);

      const summary = await service.getTransferSummary('ALL');

      expect(summary.warehouseId).toBe('ALL');
      expect(summary.totalTransfers).toBe(4);
      expect(summary.completedTransfers).toBe(3);
      expect(summary.inTransitTransfers).toBe(1);
      expect(summary.totalAmountPEN).toBe(14000.5);
      expect(summary.completedAmountPEN).toBe(9500);
      expect(summary.inTransitAmountPEN).toBe(4300.5);
      expect(summary.discrepancyAmountPEN).toBe(200);
      expect(summary.outgoingAmountPEN).toBe(14000.5);
      expect(summary.incomingAmountPEN).toBe(14000.5);
      expect(summary.routes.length).toBe(2);
      expect(summary.routes[0].originWarehouseName).toBe('Almacen Central');
      expect(summary.routes[0].destWarehouseName).toBe('Obra Torre');
    });

    it('debe separar montos enviados y recibidos cuando se consulta una sede especifica', async () => {
      vi.spyOn(prisma.warehouse, 'findUnique').mockResolvedValue({
        id: 'wh-obra-1',
        name: 'Obra Torre',
        type: WarehouseType.PROJECT_SITE,
      } as any);

      vi.spyOn(prisma, '$queryRaw').mockResolvedValueOnce([
        {
          originWarehouseId: 'wh-central',
          originWarehouseName: 'Almacen Central',
          originWarehouseType: 'CENTRAL',
          destWarehouseId: 'wh-obra-1',
          destWarehouseName: 'Obra Torre',
          destWarehouseType: 'PROJECT_SITE',
          transferCount: 2,
          completedCount: 2,
          inTransitCount: 0,
          totalAmountPEN: 9000,
          completedAmountPEN: 9000,
          inTransitAmountPEN: 0,
          discrepancyAmountPEN: 0,
          lastDispatchedAt: null,
        },
        {
          originWarehouseId: 'wh-obra-1',
          originWarehouseName: 'Obra Torre',
          originWarehouseType: 'PROJECT_SITE',
          destWarehouseId: 'wh-central',
          destWarehouseName: 'Almacen Central',
          destWarehouseType: 'CENTRAL',
          transferCount: 1,
          completedCount: 0,
          inTransitCount: 1,
          totalAmountPEN: 2400,
          completedAmountPEN: 0,
          inTransitAmountPEN: 2400,
          discrepancyAmountPEN: 0,
          lastDispatchedAt: null,
        },
      ]);

      const summary = await service.getTransferSummary('wh-obra-1');

      expect(summary.warehouseId).toBe('wh-obra-1');
      expect(summary.warehouseName).toBe('Obra Torre');
      expect(summary.totalAmountPEN).toBe(11400);
      expect(summary.incomingAmountPEN).toBe(9000);
      expect(summary.outgoingAmountPEN).toBe(2400);
      expect(summary.inTransitAmountPEN).toBe(2400);
    });

    it('debe lanzar NotFoundException si el almacen consultado en getTransferSummary no existe', async () => {
      vi.spyOn(prisma.warehouse, 'findUnique').mockResolvedValue(null);

      await expect(service.getTransferSummary('wh-inexistente')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
