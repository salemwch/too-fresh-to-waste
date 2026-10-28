import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsString, Length, Matches, MaxLength } from 'class-validator';

/** Same normalisation as `CreateUserDto`, so the unique email index compares like with like. */
function normalizedEmailTransform({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.toLowerCase().trim() : value;
}

export class CreateDriverDto {
  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @IsString()
  @IsNotEmpty()
  lastName!: string;

  @IsEmail()
  @MaxLength(255)
  @Transform(normalizedEmailTransform)
  email!: string;

  @IsString()
  @IsNotEmpty()
  phoneNumber!: string;

  @IsString()
  @Length(8, 8, { message: 'Tunisian CIN must be exactly 8 digits' })
  @Matches(/^\d{8}$/, { message: 'CIN must contain only digits' })
  idCardNumber!: string;

  @IsString()
  @IsNotEmpty()
  address!: string;
}
