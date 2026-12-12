import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

@Schema({ _id: false })
export class ShowcaseLink {
  @Prop({ default: '' })
  label: string;

  @Prop({ default: '' })
  url: string;
}

@Schema({ _id: false })
export class ShowcaseProject {
  @Prop({ default: '' })
  name: string;

  @Prop({ default: '' })
  summary: string;

  @Prop({ default: '' })
  contribution: string;

  @Prop({ type: [SchemaFactory.createForClass(ShowcaseLink)], default: [] })
  links: ShowcaseLink[];
}

@Schema({ timestamps: true })
export class ClientShowcase {
  @Prop({ required: true })
  name: string;

  @Prop({ type: [SchemaFactory.createForClass(ShowcaseProject)], default: [] })
  projects: ShowcaseProject[];

  @Prop({ default: false })
  published: boolean;
}

export const ClientShowcaseSchema = SchemaFactory.createForClass(ClientShowcase);
