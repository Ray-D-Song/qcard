export interface RichContentProps {
  text: string;
  clozeMode?: 'none' | 'hidden' | 'revealed';
  inline?: boolean;
  preserveNewlines?: boolean;
  className?: string;
  textClassName?: string;
  imageClassName?: string;
}
