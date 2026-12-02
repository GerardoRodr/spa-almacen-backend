import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Optional,
} from '@nestjs/common';
import { Currency, Prisma, Role } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { StorageService } from '../documents/storage.service.js';
import {
  CreateSupplierDto,
  SupplierBankAccountDto,
} from './dto/create-supplier.dto.js';
import { UpdateSupplierDto } from './dto/update-supplier.dto.js';
import { SupplierFilterDto } from './dto/supplier-filter.dto.js';

@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly storageService?: StorageService,
  ) {}

  // Normalizar cuentas bancarias garantizando una sola cuenta principal cuando hay elementos
  private normalizeBankAccounts(accounts: SupplierBankAccountDto[]) {
    if (!accounts.length) return [];
    const firstPrimaryIdx = accounts.findIndex((acc) => acc.isPrimary === true);
    const primaryIdx = firstPrimaryIdx >= 0 ? firstPrimaryIdx : 0;

    return accounts.map((acc, index) => ({
      bankName: acc.bankName.trim(),
      accountNumber: acc.accountNumber.trim(),
      cci: acc.cci?.trim() || null,
      currency: acc.currency ?? Currency.PEN,
      accountType: acc.accountType?.trim() || null,
      isPrimary: index === primaryIdx,
    }));
  }

  // Listar proveedores con paginacion y busqueda por RUC o razon social
  async findAll(filter: SupplierFilterDto) {
    const page = filter.page ?? 1;
    const limit = filter.limit ?? 20;
    const skip = (page - 1) * limit;

    const where: Prisma.SupplierWhereInput = {};

    if (filter.search) {
      where.OR = [
        { taxId: { contains: filter.search.trim(), mode: 'insensitive' } },
        { businessName: { contains: filter.search.trim(), mode: 'insensitive' } },
      ];
    }

    const dir: Prisma.SortOrder =
      filter.sortDir ?? (filter.sortBy === 'purchasesCount' ? 'desc' : 'asc');
    const orderBy: Prisma.SupplierOrderByWithRelationInput[] =
      filter.sortBy === 'purchasesCount'
        ? [{ purchases: { _count: dir } }, { businessName: 'asc' }]
        : [{ businessName: dir }];

    const [total, data] = await Promise.all([
      this.prisma.supplier.count({ where }),
      this.prisma.supplier.findMany({
        where,
        skip,
        take: limit,
        orderBy,
        include: {
          bankAccounts: {
            orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
          },
          _count: {
            select: { purchases: true, documents: true },
          },
        },
      }),
    ]);

    return {
      data,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  // Obtener detalle de un proveedor por identificador unico
  async findOne(id: string) {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      include: {
        bankAccounts: {
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
        },
        documents: {
          orderBy: { createdAt: 'desc' },
        },
        purchases: {
          take: 10,
          orderBy: { issueDate: 'desc' },
          select: {
            id: true,
            invoiceSeries: true,
            currency: true,
            issueDate: true,
            subtotalPEN: true,
            totalAmountPEN: true,
          },
        },
        _count: {
          select: { purchases: true, documents: true },
        },
      },
    });

    if (!supplier) {
      throw new NotFoundException('Proveedor no encontrado');
    }

    return supplier;
  }

  // Registrar nuevo proveedor comercial validando RUC unico cuando se proporciona
  async create(dto: CreateSupplierDto, user?: { id?: string; role?: Role }) {
    if (
      user?.role === Role.WAREHOUSE_KEEPER &&
      (Boolean(dto.paymentMethod?.trim()) ||
        (dto.bankAccounts && dto.bankAccounts.length > 0))
    ) {
      throw new ForbiddenException(
        'Solo administradores y moderadores pueden registrar cuentas bancarias o medio de pago',
      );
    }

    const normalizedTaxId = dto.taxId?.trim() || null;

    if (normalizedTaxId !== null) {
      const existing = await this.prisma.supplier.findUnique({
        where: { taxId: normalizedTaxId },
      });

      if (existing) {
        throw new ConflictException(
          `Ya existe un proveedor registrado con el RUC ${normalizedTaxId}`,
        );
      }
    }

    const baseData: Prisma.SupplierCreateInput = {
      taxId: normalizedTaxId,
      businessName: dto.businessName.trim(),
      contactPhone: dto.contactPhone?.trim(),
      contactEmail: dto.contactEmail?.trim(),
      address: dto.address?.trim(),
      notes: dto.notes ? dto.notes.trim() : null,
      ...(dto.paymentMethod !== undefined && {
        paymentMethod: dto.paymentMethod ? dto.paymentMethod.trim() : null,
      }),
    };

    if (dto.bankAccounts && dto.bankAccounts.length > 0) {
      const normalizedAccounts = this.normalizeBankAccounts(dto.bankAccounts);
      return this.prisma.supplier.create({
        data: {
          ...baseData,
          bankAccounts: {
            create: normalizedAccounts,
          },
        },
        include: {
          bankAccounts: true,
        },
      });
    }

    return this.prisma.supplier.create({
      data: baseData,
    });
  }

  // Actualizar datos del proveedor
  async update(id: string, dto: UpdateSupplierDto) {
    const existing = await this.prisma.supplier.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new NotFoundException('Proveedor no encontrado');
    }

    const normalizedTaxId =
      dto.taxId !== undefined ? dto.taxId?.trim() || null : undefined;

    if (normalizedTaxId && normalizedTaxId !== existing.taxId) {
      const conflict = await this.prisma.supplier.findUnique({
        where: { taxId: normalizedTaxId },
      });
      if (conflict) {
        throw new ConflictException(
          `Ya existe un proveedor registrado con el RUC ${normalizedTaxId}`,
        );
      }
    }

    const updateData: Prisma.SupplierUpdateInput = {
      ...(normalizedTaxId !== undefined && { taxId: normalizedTaxId }),
      ...(dto.businessName && { businessName: dto.businessName.trim() }),
      ...(dto.contactPhone !== undefined && {
        contactPhone: dto.contactPhone ? dto.contactPhone.trim() : null,
      }),
      ...(dto.contactEmail !== undefined && {
        contactEmail: dto.contactEmail ? dto.contactEmail.trim() : null,
      }),
      ...(dto.address !== undefined && {
        address: dto.address ? dto.address.trim() : null,
      }),
      ...(dto.notes !== undefined && {
        notes: dto.notes ? dto.notes.trim() : null,
      }),
      ...(dto.paymentMethod !== undefined && {
        paymentMethod: dto.paymentMethod ? dto.paymentMethod.trim() : null,
      }),
    };

    if (dto.bankAccounts !== undefined) {
      const normalizedAccounts = this.normalizeBankAccounts(dto.bankAccounts);
      return this.prisma.$transaction(async (tx) => {
        await tx.supplier.update({
          where: { id },
          data: updateData,
        });

        await tx.supplierBankAccount.deleteMany({
          where: { supplierId: id },
        });

        if (normalizedAccounts.length > 0) {
          await tx.supplierBankAccount.createMany({
            data: normalizedAccounts.map((acc) => ({
              ...acc,
              supplierId: id,
            })),
          });
        }

        return tx.supplier.findUnique({
          where: { id },
          include: {
            bankAccounts: {
              orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
            },
            documents: {
              orderBy: { createdAt: 'desc' },
            },
            _count: {
              select: { purchases: true, documents: true },
            },
          },
        });
      });
    }

    return this.prisma.supplier.update({
      where: { id },
      data: updateData,
    });
  }

  // Eliminar fisicamente un proveedor sin compras asociadas
  async remove(id: string) {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      include: {
        documents: {
          select: { id: true, storedPath: true },
        },
        _count: {
          select: { purchases: true },
        },
      },
    });

    if (!supplier) {
      throw new NotFoundException('Proveedor no encontrado');
    }

    const purchasesCount = supplier._count?.purchases ?? 0;
    if (purchasesCount > 0) {
      throw new BadRequestException(
        `No se puede eliminar el proveedor "${supplier.businessName}" porque tiene ${purchasesCount} compra(s) asociada(s). Reasigne primero sus comprobantes desde el modulo de Compras.`,
      );
    }

    await this.prisma.supplier.delete({ where: { id } });

    if (this.storageService && supplier.documents?.length) {
      await Promise.allSettled(
        supplier.documents.map((d) =>
          this.storageService!.deleteFile(d.storedPath),
        ),
      );
    }

    return {
      deleted: true,
      message: 'Proveedor eliminado permanentemente.',
    };
  }
}
