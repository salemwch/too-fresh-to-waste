import { ApiProperty } from '@nestjs/swagger';

/** `GET /establishments/:id/documents/:documentType/url`: a short-lived link to one legal document. */
export class DocumentLinkResponseDto {
  @ApiProperty({
    type: String,
    description:
      'A signed URL to the document in the private bucket. Open it at once; it stops working after expiresInSeconds.',
    example:
      'https://<project>.supabase.co/storage/v1/object/sign/private-uploads/establishments/507f1f77bcf86cd799439011/documents/business_license_1625097600000_abc123.pdf?token=...',
  })
  url!: string;

  @ApiProperty({
    type: Number,
    description: 'How long the URL stays valid, in seconds.',
    example: 300,
  })
  expiresInSeconds!: number;
}
