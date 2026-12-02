export interface EditableDocumentData {
  id?: string;
  filename: string;
  markdownContent: string;
}

export interface DocumentEditorModalProps {
  visible: boolean;
  doc: EditableDocumentData | null;
  projectId: string;
  onClose: () => void;
  onSaved: (saved: { id: string; filename: string; markdownContent: string }) => void;
}
