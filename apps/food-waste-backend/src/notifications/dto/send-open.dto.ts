import { ApiProperty } from '@nestjs/swagger';

/** `POST /notifications/sends/:sendId/open`: the first open, also on a repeat. */
export class SendOpenedResponseDto {
  @ApiProperty({ type: String, description: 'The push that was opened' })
  sendId!: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'When it was first opened; a repeat changes nothing',
  })
  openedAt!: string;
}
