/** The inserted results can only be placed in a clearly editable, non-selection area with stable identity; shared between the formal host and internal practice. */
export function canInsertWritingResult(target: {
  selection: string | null;
  selectionKnownEmpty: boolean;
  editable: boolean;
  stable: boolean;
}): boolean {
  return (
    target.selection === null && target.selectionKnownEmpty && target.editable && target.stable
  );
}
