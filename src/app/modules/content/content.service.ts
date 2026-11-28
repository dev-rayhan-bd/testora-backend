import { TContent } from './content.constant';
import { TContentPayload } from './content.interface';
import { Content } from './content.model';

const TYPE_TITLE_MAP: Record<string, { en: string; sq: string }> = {
  'privacy-policy': { en: 'Privacy Policy', sq: 'Politika e Privatësisë' },
  'terms-and-condition': { en: 'Terms and Conditions', sq: 'Kushtet dhe Afatet' },
  'about-us': { en: 'About Us', sq: 'Rreth Nesh' },
};

const TYPE_ALIAS_MAP: Record<string, TContent> = {
  'privacy': 'privacy-policy',
  'privacy-policy': 'privacy-policy',
  'terms': 'terms-and-condition',
  'terms-and-condition': 'terms-and-condition',
  'terms-and-conditions': 'terms-and-condition',
  'about': 'about-us',
  'about-us': 'about-us',
};

const normalizeContentType = (rawType: string): TContent => {
  const key = (rawType || '').trim().toLowerCase();
  return TYPE_ALIAS_MAP[key] || (rawType as TContent);
};

const createOrUpdatePage = async (payload: TContentPayload) => {
  const normalizedType = normalizeContentType(payload.type);
  const titles = TYPE_TITLE_MAP[normalizedType];
  const data: any = {
    ...payload,
    type: normalizedType,
    title: payload.title || payload.titleInEnglish || titles?.en || normalizedType,
    content: payload.content || payload.contentInEnglish || payload.contentInAlbanian || '',
  };
  const page = await Content.findOneAndUpdate({ type: normalizedType }, data, {
    upsert: true,
    new: true,
  });
  return page;
};

const getContentByType = async (type: string, lang?: string) => {
  const normalizedType = normalizeContentType(type);
  const page = await Content.findOne({ type: normalizedType }).lean();
  if (!page) return null;

  const normalizedLang = (lang || '').trim().toLowerCase();
  const isAlbanian = ['sq', 'al', 'albanian'].includes(normalizedLang);
  const isEnglish = ['en', 'english'].includes(normalizedLang);

  const titles = TYPE_TITLE_MAP[normalizedType];

  if (isAlbanian) {
    return {
      ...page,
      lang: 'albanian',
      title: (page as any).titleInAlbanian || titles?.sq || page.title,
      content: (page as any).contentInAlbanian || page.content,
    };
  }

  if (isEnglish) {
    return {
      ...page,
      lang: 'english',
      title: (page as any).titleInEnglish || titles?.en || page.title,
      content: (page as any).contentInEnglish || page.content,
    };
  }

  return page;
};

const getAllContent = async () => {
  return Content.find();
};

export const ContentService = {
  createOrUpdatePage,
  getContentByType,
  getAllContent,
};
