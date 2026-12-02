export interface RichContentProps {
  text: string;
  clozeMode?: 'none' | 'hidden' | 'revealed';
  inline?: boolean;
  preserveNewlines?: boolean;
  variant?: 'compact' | 'document';
  className?: string;
  textClassName?: string;
  imageClassName?: string;
  onSelectTextForCard?: (selectedText: string) => void;
}
