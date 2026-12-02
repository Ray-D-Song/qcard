export interface RichContentProps {
  text: string;
  clozeMode?: 'none' | 'hidden' | 'revealed' | 'input';
  clozeInputs?: string[];
  onClozeInputChange?: (blankIndex: number, value: string) => void;
  clozeInputEditable?: boolean;
  onClozeSubmit?: () => void;
  inline?: boolean;
  preserveNewlines?: boolean;
  variant?: 'compact' | 'document';
  className?: string;
  textClassName?: string;
  imageClassName?: string;
  onSelectTextForCard?: (selectedText: string) => void;
}
