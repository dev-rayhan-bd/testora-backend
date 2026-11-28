import { Types } from "mongoose";
import { TContent } from "./content.constant";

export interface IContent {
  _id?: Types.ObjectId;
  type: TContent;
  title: string;
  titleInEnglish?: string;
  titleInAlbanian?: string;
  content: string;
  contentInEnglish?: string;
  contentInAlbanian?: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface TContentPayload {
  type: TContent;
  title?: string;
  titleInEnglish?: string;
  titleInAlbanian?: string;
  content?: string;
  contentInEnglish?: string;
  contentInAlbanian?: string;
}