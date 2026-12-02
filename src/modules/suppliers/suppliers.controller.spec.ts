import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Reflector } from '@nestjs/core';
import { BadRequestException } from '@nestjs/common';
import { Role } from '@prisma/client';
import { SuppliersController } from './suppliers.controller.js';
import { SuppliersService } from './suppliers.service.js';
import { DocumentsService } from '../documents/documents.service.js';
import { ROLES_KEY } from '../../common/decorators/roles.decorator.js';

describe('SuppliersController', () => {
  let controller: SuppliersController;
  let suppliersService: {
    create: ReturnType<typeof vi.fn>;
  };
  let documentsService: {
    uploadMultiple: ReturnType<typeof vi.fn>;
    removeSupplierAttachment: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    suppliersService = {
      create: vi.fn(),
    };
    documentsService = {
      uploadMultiple: vi.fn(),
      removeSupplierAttachment: vi.fn(),
    };

    controller = new SuppliersController(
      suppliersService as unknown as SuppliersService,
      documentsService as unknown as DocumentsService,
    );
  });

  describe('create', () => {
    it('debe permitir roles ADMIN, MODERATOR y WAREHOUSE_KEEPER', () => {
      const reflector = new Reflector();
      const roles = reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
        SuppliersController.prototype.create,
        SuppliersController,
      ]);

      expect(roles).toEqual([Role.ADMIN, Role.MODERATOR, Role.WAREHOUSE_KEEPER]);
    });

    it('debe delegar create al servicio pasando dto y usuario actual', async () => {
      const dto = { businessName: 'PROVEEDOR S.A.C.' };
      const user = { id: 'u-1', role: Role.ADMIN };
      suppliersService.create.mockResolvedValue({ id: 'sup-1', ...dto });

      const result = await controller.create(dto, user);

      expect(suppliersService.create).toHaveBeenCalledWith(dto, user);
      expect(result).toEqual({ id: 'sup-1', ...dto });
    });
  });

  describe('uploadAttachments', () => {
    it('debe permitir solo ADMIN y MODERATOR', () => {
      const reflector = new Reflector();
      const roles = reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
        SuppliersController.prototype.uploadAttachments,
        SuppliersController,
      ]);

      expect(roles).toContain(Role.ADMIN);
      expect(roles).toContain(Role.MODERATOR);
      expect(roles).not.toContain(Role.WAREHOUSE_KEEPER);
    });

    it('debe lanzar BadRequestException si no se envia ningun archivo', () => {
      expect(() =>
        controller.uploadAttachments('sup-1', {}, { id: 'u-1', role: Role.ADMIN }),
      ).toThrow(BadRequestException);
    });

    it('debe delegar a documentsService.uploadMultiple con supplierId e isConfidential false', async () => {
      const file = {
        buffer: Buffer.from('%PDF-1.4'),
        originalname: 'ficha.pdf',
        mimetype: 'application/pdf',
      };
      const user = { id: 'u-1', role: Role.MODERATOR };
      documentsService.uploadMultiple.mockResolvedValue([{ id: 'doc-1' }]);

      const result = await controller.uploadAttachments(
        'sup-1',
        { files: [file] },
        user,
      );

      expect(documentsService.uploadMultiple).toHaveBeenCalledWith(
        [file],
        { supplierId: 'sup-1', isConfidential: false },
        user,
      );
      expect(result).toEqual([{ id: 'doc-1' }]);
    });
  });

  describe('removeAttachment', () => {
    it('debe permitir solo ADMIN y MODERATOR', () => {
      const reflector = new Reflector();
      const roles = reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
        SuppliersController.prototype.removeAttachment,
        SuppliersController,
      ]);

      expect(roles).toContain(Role.ADMIN);
      expect(roles).toContain(Role.MODERATOR);
      expect(roles).not.toContain(Role.WAREHOUSE_KEEPER);
    });

    it('debe delegar removeAttachment a documentsService.removeSupplierAttachment', async () => {
      const expected = { id: 'doc-1', supplierId: 'sup-1', deleted: true };
      documentsService.removeSupplierAttachment.mockResolvedValue(expected);

      const result = await controller.removeAttachment('sup-1', 'doc-1');

      expect(documentsService.removeSupplierAttachment).toHaveBeenCalledWith(
        'sup-1',
        'doc-1',
      );
      expect(result).toEqual(expected);
    });
  });
});
