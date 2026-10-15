import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { EmailModule } from '../email/email.module';

import { CareersController } from './careers.controller';
import { CareersService } from './careers.service';
import { CareerApplication, CareerApplicationSchema } from './schemas/career-application.schema';

@Module({
  imports: [
    MongooseModule.forFeature([{ name: CareerApplication.name, schema: CareerApplicationSchema }]),
    EmailModule,
  ],
  controllers: [CareersController],
  providers: [CareersService],
})
export class CareersModule {}
