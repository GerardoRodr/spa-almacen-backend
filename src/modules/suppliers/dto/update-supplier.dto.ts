import {
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { SupplierBankAccountDto } from './create-supplier.dto.js';

export class UpdateSupplierDto {
  @ApiPropertyOptional({
    example: '20100138112',
    description: 'Numero de RUC del proveedor (11 digitos numericos, opcional o null para limpiar)',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString({ message: 'El RUC debe ser una cadena de texto' })
  @Matches(/^[0-9]{11}$/, {
    message: 'El RUC debe estar compuesto exactamente por 11 digitos numericos',
  })
  taxId?: string | null;

  @ApiPropertyOptional({
    example: 'CORPORACION ACEROS AREQUIPA S.A.',
    description: 'Razon social o nombre comercial del proveedor',
  })
  @IsOptional()
  @IsString({ message: 'La razon social debe ser una cadena de texto' })
  businessName?: string;

  @ApiPropertyOptional({
    example: '+51 1 5171800',
    description: 'Telefono de contacto principal o ventas',
  })
  @IsOptional()
  @IsString({ message: 'El telefono debe ser una cadena de texto' })
  contactPhone?: string;

  @ApiPropertyOptional({
    example: 'ventas@acerosarequipa.com',
    description: 'Correo electronico para envio de cotizaciones y facturas',
  })
  @IsOptional()
  @IsEmail({}, { message: 'El correo electronico de contacto no es valido' })
  contactEmail?: string;

  @ApiPropertyOptional({
    example: 'Av. Enrique Meiggs 297, Callao',
    description: 'Direccion fiscal o del centro de distribucion',
  })
  @IsOptional()
  @IsString({ message: 'La direccion debe ser una cadena de texto' })
  address?: string;

  @ApiPropertyOptional({
    example: 'Proveedor homologado para suministros de cemento y fierro',
    description: 'Observaciones de cumplimiento, puntualidad o notas operativas',
  })
  @IsOptional()
  @IsString({ message: 'Las observaciones deben ser una cadena de texto' })
  @MaxLength(1000, { message: 'Las observaciones no pueden exceder 1000 caracteres' })
  notes?: string;

  @ApiPropertyOptional({
    example: 'TRANSFERENCIA BANCARIA',
    description: 'Medio o condicion de pago habitual del proveedor (null para limpiar)',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString({ message: 'El medio de pago debe ser una cadena de texto' })
  @MaxLength(80, { message: 'El medio de pago no puede exceder 80 caracteres' })
  paymentMethod?: string | null;

  @ApiPropertyOptional({
    type: [SupplierBankAccountDto],
    description: 'Lista completa de cuentas bancarias del proveedor (reemplaza las existentes)',
  })
  @IsOptional()
  @IsArray({ message: 'bankAccounts debe ser un arreglo' })
  @ValidateNested({ each: true })
  @Type(() => SupplierBankAccountDto)
  bankAccounts?: SupplierBankAccountDto[];
}
