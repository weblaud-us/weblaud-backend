import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

@Schema({ _id: false })
export class ShowcaseLink {
  @Prop({ default: '' })
  label: string;

  @Prop({ default: '' })
  url: string;
}

@Schema({ _id: false })
export class ShowcaseQuote {
  @Prop({ default: '' })
  text: string;

  @Prop({ default: '' })
  author: string;

  @Prop({ default: '' })
  role: string;
}

@Schema({ _id: false })
export class ShowcaseProject {
  @Prop({ default: '' })
  name: string;

  @Prop({ default: '' })
  summary: string;

  @Prop({ default: '' })
  contribution: string;

  // The media and proof fields are optional in TypeScript because entries
  // saved before they existed come back from lean() reads without them.

  /** Public https URL of an uploaded screenshot; empty when there is none. */
  @Prop({ default: '' })
  image?: string;

  @Prop({ default: '' })
  imageAlt?: string;

  /** Short, sourced proof points such as store installs or ratings. */
  @Prop({ type: [String], default: [] })
  highlights?: string[];

  @Prop({ type: [SchemaFactory.createForClass(ShowcaseLink)], default: [] })
  links: ShowcaseLink[];
}

@Schema({ timestamps: true })
export class ClientShowcase {
  @Prop({ required: true })
  name: string;

  /** Public https URL of an uploaded logo; empty when there is none. */
  @Prop({ default: '' })
  logo?: string;

  @Prop({
    type: SchemaFactory.createForClass(ShowcaseQuote),
    default: () => ({}),
  })
  quote?: ShowcaseQuote;

  @Prop({ type: [SchemaFactory.createForClass(ShowcaseProject)], default: [] })
  projects: ShowcaseProject[];

  @Prop({ default: false })
  published: boolean;
}

export const ClientShowcaseSchema = SchemaFactory.createForClass(ClientShowcase);
