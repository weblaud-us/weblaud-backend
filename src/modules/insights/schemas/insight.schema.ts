import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type InsightDocument = Insight & Document;

export enum InsightCategory {
  ENGINEERING = 'Engineering',
  ARCHITECTURE = 'Architecture',
  AI_ML = 'AI & ML',
  OPERATIONS = 'Operations',
}

export const INSIGHT_PRODUCTS = ['laudline', 'laudeai'] as const;
export type InsightProduct = (typeof INSIGHT_PRODUCTS)[number];

@Schema({ _id: false })
export class InsightImage {
  @Prop({ required: true, trim: true })
  url: string;

  @Prop({ required: true, trim: true })
  alt: string;

  @Prop({ trim: true })
  caption?: string;

  @Prop({ required: true, min: 1 })
  width: number;

  @Prop({ required: true, min: 1 })
  height: number;
}

const InsightImageSchema = SchemaFactory.createForClass(InsightImage);

class InsightAuthor {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  role: string;

  @Prop()
  avatarUrl: string;
}

class InsightContentSection {
  @Prop({ required: true })
  heading: string;

  @Prop({ required: true })
  text: string;

  @Prop({ type: InsightImageSchema })
  image?: InsightImage;
}

@Schema({ timestamps: true })
export class Insight {
  @Prop({ required: true, unique: true, trim: true })
  slug: string;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ required: true })
  summary: string;

  @Prop({ type: InsightImageSchema })
  coverImage?: InsightImage | null;

  @Prop({ trim: true })
  seoTitle?: string;

  @Prop({ trim: true })
  seoDescription?: string;

  @Prop({ type: String, enum: INSIGHT_PRODUCTS })
  relatedProduct?: InsightProduct | null;

  @Prop({ required: true, enum: InsightCategory })
  category: InsightCategory;

  @Prop({ required: true })
  readTime: string;

  @Prop({ required: true, type: Date })
  publishedAt: Date;

  @Prop({ type: InsightAuthor, required: true })
  author: InsightAuthor;

  @Prop({ required: true })
  directAnswer: string;

  @Prop({ type: [String], default: [] })
  keyTakeaways: string[];

  @Prop({ type: [InsightContentSection], default: [] })
  content: InsightContentSection[];

  @Prop({ default: true })
  isActive: boolean;

  @Prop({ select: false })
  editorialBatchId?: string;
}

export const InsightSchema = SchemaFactory.createForClass(Insight);
