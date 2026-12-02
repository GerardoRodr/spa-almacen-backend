import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Currency } from '@prisma/client';

export class SupplierBankAccountDto {
  @ApiProperty({
    example: 'BCP',
    description: 'Nombre de la entidad bancaria',
  })
  @IsString({ message: 'El nombre del banco debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El nombre del banco es obligatorio' })
  @MaxLength(100, { message: 'El nombre del banco no puede exceder 100 caracteres' })
  bankName: string;

  @ApiProperty({
    example: '191-2345678-0-90',
    description: 'Numero de cuenta bancaria',
  })
  @IsString({ message: 'El numero de cuenta debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'El numero de cuenta es obligatorio' })
  @MaxLength(50, { message: 'El numero de cuenta no puede exceder 50 caracteres' })
  accountNumber: string;

  @ApiPropertyOptional({
    example: '00219100234567809055',
    description: 'Codigo de cuenta interbancario (CCI)',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString({ message: 'El CCI debe ser una cadena de texto' })
  @MaxLength(30, { message: 'El CCI no puede exceder 30 caracteres' })
  cci?: string | null;

  @ApiPropertyOptional({
    enum: Currency,
    default: Currency.PEN,
    description: 'Moneda de la cuenta bancaria',
  })
  @IsOptional()
  @IsEnum(Currency, { message: 'La moneda debe ser PEN o USD' })
  currency?: Currency;

  @ApiPropertyOptional({
    example: 'CORRIENTE',
    description: 'Tipo de cuenta (CORRIENTE, AHORROS, DETRACCIONES, etc.)',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString({ message: 'El tipo de cuenta debe ser una cadena de texto' })
  @MaxLength(40, { message: 'El tipo de cuenta no puede exceder 40 caracteres' })
  accountType?: string | null;

  @ApiPropertyOptional({
    example: true,
    description: 'Indica si es la cuenta principal del proveedor',
  })
  @IsOptional()
  @IsBoolean({ message: 'isPrimary debe ser un valor booleano' })
  isPrimary?: boolean;
}

export class CreateSupplierDto {
  @ApiPropertyOptional({
    example: '20100138112',
    description: 'Numero de RUC del proveedor (11 digitos numericos, opcional)',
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

  @ApiProperty({
    example: 'CORPORACION ACEROS AREQUIPA S.A.',
    description: 'Razon social o nombre comercial del proveedor',
  })
  @IsString({ message: 'La razon social debe ser una cadena de texto' })
  @IsNotEmpty({ message: 'La razon social no puede estar vacia' })
  businessName: string;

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
    description: 'Medio o condicion de pago habitual del proveedor',
    nullable: true,
  })
  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed === '' ? undefined : trimmed;
  })
  @ValidateIf((_, v) => v !== null && v !== undefined)
  @IsString({ message: 'El medio de pago debe ser una cadena de texto' })
  @MaxLength(80, { message: 'El medio de pago no puede exceder 80 caracteres' })
  paymentMethod?: string | null;

  @ApiPropertyOptional({
    type: [SupplierBankAccountDto],
    description: 'Cuentas bancarias asociadas al proveedor',
  })
  @IsOptional()
  @IsArray({ message: 'bankAccounts debe ser un arreglo' })
  @ValidateNested({ each: true })
  @Type(() => SupplierBankAccountDto)
  bankAccounts?: SupplierBankAccountDto[];
}
