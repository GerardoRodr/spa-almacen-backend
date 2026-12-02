import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import {
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { Currency, Role } from '@prisma/client';
import { SuppliersService } from './suppliers.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../documents/storage.service.js';

describe('SuppliersService', () => {
  let service: SuppliersService;
  let storageService: {
    deleteFile: ReturnType<typeof vi.fn>;
  };
  let prisma: {
    supplier: {
      findMany: ReturnType<typeof vi.fn>;
      findUnique: ReturnType<typeof vi.fn>;
      count: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      delete: ReturnType<typeof vi.fn>;
    };
    supplierBankAccount: {
      deleteMany: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    storageService = {
      deleteFile: vi.fn().mockResolvedValue(undefined),
    };

    prisma = {
      supplier: {
        findMany: vi.fn(),
        findUnique: vi.fn(),
        count: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        delete: vi.fn(),
      },
      supplierBankAccount: {
        deleteMany: vi.fn(),
        createMany: vi.fn(),
      },
      $transaction: vi.fn(),
    };
    prisma.$transaction.mockImplementation((cb: (tx: typeof prisma) => unknown) =>
      cb(prisma),
    );

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SuppliersService,
        {
          provide: PrismaService,
          useValue: prisma,
        },
        {
          provide: StorageService,
          useValue: storageService,
        },
      ],
    }).compile();

    service = module.get<SuppliersService>(SuppliersService);
  });

  it('debe estar definido', () => {
    expect(service).toBeDefined();
  });

  describe('findAll', () => {
    it('debe retornar lista paginada de proveedores', async () => {
      const mockSuppliers = [
        {
          id: 'sup-1',
          taxId: '20100138112',
          businessName: 'ACEROS AREQUIPA',
          _count: { purchases: 3 },
        },
      ];

      prisma.supplier.count.mockResolvedValue(1);
      prisma.supplier.findMany.mockResolvedValue(mockSuppliers);

      const result = await service.findAll({ page: 1, limit: 10 });

      expect(result.data).toEqual(mockSuppliers);
      expect(result.meta.total).toBe(1);
      expect(result.meta.totalPages).toBe(1);
      expect(prisma.supplier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ businessName: 'asc' }],
        }),
      );
    });

    it('debe ordenar por cantidad de compras cuando sortBy es purchasesCount', async () => {
      prisma.supplier.count.mockResolvedValue(0);
      prisma.supplier.findMany.mockResolvedValue([]);

      await service.findAll({
        page: 1,
        limit: 10,
        sortBy: 'purchasesCount',
        sortDir: 'desc',
      });

      expect(prisma.supplier.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          orderBy: [{ purchases: { _count: 'desc' } }, { businessName: 'asc' }],
        }),
      );
    });
  });

  describe('findOne', () => {
    it('debe retornar el proveedor si existe', async () => {
      const mockSupplier = {
        id: 'sup-1',
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
        purchases: [],
        _count: { purchases: 0 },
      };

      prisma.supplier.findUnique.mockResolvedValue(mockSupplier);

      const result = await service.findOne('sup-1');
      expect(result).toEqual(mockSupplier);
    });

    it('debe lanzar NotFoundException si el proveedor no existe', async () => {
      prisma.supplier.findUnique.mockResolvedValue(null);

      await expect(service.findOne('inexistente')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    it('debe registrar un nuevo proveedor exitosamente', async () => {
      const dto = {
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
        contactPhone: '+51 1 5171800',
        contactEmail: 'ventas@aceros.com',
        address: 'Av. Meiggs 297',
      };

      prisma.supplier.findUnique.mockResolvedValue(null);
      prisma.supplier.create.mockResolvedValue({ id: 'sup-1', ...dto });

      const result = await service.create(dto);
      expect(result.id).toBe('sup-1');
      expect(prisma.supplier.create).toHaveBeenCalled();
    });

    it('debe registrar un nuevo proveedor exitosamente con observaciones', async () => {
      const dto = {
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
        contactPhone: '+51 1 5171800',
        contactEmail: 'ventas@aceros.com',
        address: 'Av. Meiggs 297',
        notes: 'Proveedor con entregas en 24h',
      };

      prisma.supplier.findUnique.mockResolvedValue(null);
      prisma.supplier.create.mockResolvedValue({ id: 'sup-1', ...dto });

      const result = await service.create(dto);
      expect(result.id).toBe('sup-1');
      expect(prisma.supplier.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          notes: 'Proveedor con entregas en 24h',
        }),
      });
    });

    it('debe lanzar ConflictException si el RUC ya esta registrado', async () => {
      const dto = {
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
      };

      prisma.supplier.findUnique.mockResolvedValue({ id: 'otro-sup' });

      await expect(service.create(dto)).rejects.toThrow(ConflictException);
    });

    it('debe registrar un proveedor sin taxId persistiendo null y sin validar unicidad', async () => {
      const dto = {
        businessName: 'PROVEEDOR LOCAL SIN RUC',
      };

      prisma.supplier.create.mockResolvedValue({
        id: 'sup-no-ruc',
        taxId: null,
        businessName: 'PROVEEDOR LOCAL SIN RUC',
      });

      const result = await service.create(dto);

      expect(result.taxId).toBeNull();
      expect(prisma.supplier.findUnique).not.toHaveBeenCalled();
      expect(prisma.supplier.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          taxId: null,
          businessName: 'PROVEEDOR LOCAL SIN RUC',
        }),
      });
    });

    it('debe registrar cuentas bancarias normalizando principal unica y moneda', async () => {
      const dto = {
        businessName: 'PROVEEDOR BANCARIZADO S.A.C.',
        paymentMethod: 'TRANSFERENCIA',
        bankAccounts: [
          {
            bankName: ' BCP ',
            accountNumber: ' 191-0001 ',
            cci: '',
            accountType: ' CORRIENTE ',
          },
          {
            bankName: 'BBVA',
            accountNumber: '0011-0002',
            currency: Currency.USD,
            isPrimary: false,
          },
        ],
      };

      prisma.supplier.create.mockResolvedValue({
        id: 'sup-bank',
        ...dto,
      });

      await service.create(dto, { id: 'admin-1', role: Role.ADMIN });

      expect(prisma.supplier.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          paymentMethod: 'TRANSFERENCIA',
          bankAccounts: {
            create: [
              {
                bankName: 'BCP',
                accountNumber: '191-0001',
                cci: null,
                currency: Currency.PEN,
                accountType: 'CORRIENTE',
                isPrimary: true,
              },
              {
                bankName: 'BBVA',
                accountNumber: '0011-0002',
                cci: null,
                currency: Currency.USD,
                accountType: null,
                isPrimary: false,
              },
            ],
          },
        }),
        include: { bankAccounts: true },
      });
    });

    it('debe bloquear con ForbiddenException si WAREHOUSE_KEEPER envia cuentas o medio de pago', async () => {
      await expect(
        service.create(
          {
            businessName: 'PROVEEDOR TEST',
            paymentMethod: 'CONTADO',
          },
          { id: 'wk-1', role: Role.WAREHOUSE_KEEPER },
        ),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.create(
          {
            businessName: 'PROVEEDOR TEST',
            bankAccounts: [
              {
                bankName: 'BCP',
                accountNumber: '191-123',
              },
            ],
          },
          { id: 'wk-1', role: Role.WAREHOUSE_KEEPER },
        ),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('update', () => {
    it('debe actualizar el proveedor y sus observaciones correctamente', async () => {
      const existing = {
        id: 'sup-1',
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
        notes: null,
      };

      prisma.supplier.findUnique.mockResolvedValue(existing);
      prisma.supplier.update.mockResolvedValue({
        ...existing,
        businessName: 'ACEROS AREQUIPA S.A.',
        notes: 'Calificacion A+',
      });

      const result = await service.update('sup-1', {
        businessName: 'ACEROS AREQUIPA S.A.',
        notes: 'Calificacion A+',
      });

      expect(result.businessName).toBe('ACEROS AREQUIPA S.A.');
      expect(prisma.supplier.update).toHaveBeenCalledWith({
        where: { id: 'sup-1' },
        data: expect.objectContaining({
          notes: 'Calificacion A+',
        }),
      });
    });

    it('debe permitir limpiar taxId a null sin lanzar ConflictException', async () => {
      const existing = {
        id: 'sup-1',
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
      };

      prisma.supplier.findUnique.mockResolvedValueOnce(existing);
      prisma.supplier.update.mockResolvedValue({
        ...existing,
        taxId: null,
      });

      const result = await service.update('sup-1', { taxId: null });

      expect(result.taxId).toBeNull();
      expect(prisma.supplier.findUnique).toHaveBeenCalledTimes(1);
      expect(prisma.supplier.update).toHaveBeenCalledWith({
        where: { id: 'sup-1' },
        data: expect.objectContaining({
          taxId: null,
        }),
      });
    });

    it('debe lanzar NotFoundException si el proveedor a actualizar no existe', async () => {
      prisma.supplier.findUnique.mockResolvedValue(null);

      await expect(
        service.update('inexistente', { businessName: 'Test' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('debe reemplazar cuentas bancarias en transaccion y actualizar paymentMethod', async () => {
      const existing = {
        id: 'sup-1',
        taxId: '20100138112',
        businessName: 'ACEROS AREQUIPA',
      };
      const updated = {
        ...existing,
        paymentMethod: 'CREDITO 30 DIAS',
        bankAccounts: [
          {
            id: 'ba-1',
            supplierId: 'sup-1',
            bankName: 'Interbank',
            accountNumber: '200-300',
            cci: '003200',
            currency: Currency.USD,
            accountType: 'CORRIENTE',
            isPrimary: true,
          },
        ],
        documents: [],
        _count: { purchases: 0, documents: 0 },
      };

      prisma.supplier.findUnique
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(updated);
      prisma.supplier.update.mockResolvedValue(existing);
      prisma.supplierBankAccount.deleteMany.mockResolvedValue({ count: 1 });
      prisma.supplierBankAccount.createMany.mockResolvedValue({ count: 1 });

      const result = await service.update('sup-1', {
        paymentMethod: 'CREDITO 30 DIAS',
        bankAccounts: [
          {
            bankName: 'Interbank',
            accountNumber: '200-300',
            cci: '003200',
            currency: Currency.USD,
            accountType: 'CORRIENTE',
            isPrimary: true,
          },
          {
            bankName: 'BCP',
            accountNumber: '191-999',
            isPrimary: true,
          },
        ],
      });

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.supplier.update).toHaveBeenCalledWith({
        where: { id: 'sup-1' },
        data: expect.objectContaining({
          paymentMethod: 'CREDITO 30 DIAS',
        }),
      });
      expect(prisma.supplierBankAccount.deleteMany).toHaveBeenCalledWith({
        where: { supplierId: 'sup-1' },
      });
      expect(prisma.supplierBankAccount.createMany).toHaveBeenCalledWith({
        data: [
          {
            supplierId: 'sup-1',
            bankName: 'Interbank',
            accountNumber: '200-300',
            cci: '003200',
            currency: Currency.USD,
            accountType: 'CORRIENTE',
            isPrimary: true,
          },
          {
            supplierId: 'sup-1',
            bankName: 'BCP',
            accountNumber: '191-999',
            cci: null,
            currency: Currency.PEN,
            accountType: null,
            isPrimary: false,
          },
        ],
      });
      expect(result).toEqual(updated);
    });
  });

  describe('remove', () => {
    it('debe eliminar fisicamente el proveedor si no tiene compras asociadas', async () => {
      prisma.supplier.findUnique.mockResolvedValue({
        id: 'sup-dup',
        businessName: 'PROVEEDOR DUPLICADO',
        _count: { purchases: 0 },
      });
      prisma.supplier.delete.mockResolvedValue({ id: 'sup-dup' });

      const result = await service.remove('sup-dup');

      expect(prisma.supplier.delete).toHaveBeenCalledWith({
        where: { id: 'sup-dup' },
      });
      expect(result).toEqual({
        deleted: true,
        message: 'Proveedor eliminado permanentemente.',
      });
    });

    it('debe lanzar BadRequestException si el proveedor tiene compras asociadas', async () => {
      prisma.supplier.findUnique.mockResolvedValue({
        id: 'sup-1',
        businessName: 'ACEROS AREQUIPA',
        _count: { purchases: 2 },
      });

      await expect(service.remove('sup-1')).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.supplier.delete).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException si el proveedor a eliminar no existe', async () => {
      prisma.supplier.findUnique.mockResolvedValue(null);

      await expect(service.remove('inexistente')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('debe limpiar los archivos adjuntos en disco cuando elimina proveedor con documentos', async () => {
      prisma.supplier.findUnique.mockResolvedValue({
        id: 'sup-docs',
        businessName: 'PROVEEDOR CON DOCS',
        documents: [
          { id: 'doc-1', storedPath: 'suppliers/2026/12/ficha.pdf' },
          { id: 'doc-2', storedPath: 'suppliers/2026/12/catalogo.webp' },
        ],
        _count: { purchases: 0 },
      });
      prisma.supplier.delete.mockResolvedValue({ id: 'sup-docs' });

      const result = await service.remove('sup-docs');

      expect(prisma.supplier.delete).toHaveBeenCalledWith({
        where: { id: 'sup-docs' },
      });
      expect(storageService.deleteFile).toHaveBeenCalledTimes(2);
      expect(storageService.deleteFile).toHaveBeenCalledWith(
        'suppliers/2026/12/ficha.pdf',
      );
      expect(storageService.deleteFile).toHaveBeenCalledWith(
        'suppliers/2026/12/catalogo.webp',
      );
      expect(result.deleted).toBe(true);
    });
  });
});
