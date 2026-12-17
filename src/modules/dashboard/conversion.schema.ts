import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Types } from 'mongoose';

// The lead source and id form the primary key. Reserve the two ids before
// any user-visible side effects, so a retry cannot create duplicate records.
@Schema({ timestamps: true })
export class LeadConversion {
  declare createdAt: Date;
  @Prop({ type: String }) _id: string;
  @Prop({ type: Types.ObjectId, required: true }) organization: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true }) project: Types.ObjectId;
  @Prop() organizationName: string;
  @Prop() email: string;
  @Prop() createOrganization: boolean;
  @Prop() invitedAt?: Date;
  @Prop() completedAt?: Date;
}
export const LeadConversionSchema =
  SchemaFactory.createForClass(LeadConversion);
