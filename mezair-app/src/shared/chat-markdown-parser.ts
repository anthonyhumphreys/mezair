import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const parser = unified().use(remarkParse).use(remarkGfm).freeze();
export const parseChatMarkdown = (content: string) => parser.parse(content);
