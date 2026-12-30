import {
  type CliRenderer,
  InputRenderable,
  type KeyEvent,
  type OptimizedBuffer,
  Selection,
  TextareaRenderable,
} from "@opentui/core"
import { extend } from "@opentui/solid"
import { stepWord } from "../input/undo.ts"
import { pressed } from "../keys/keymap.ts"

// Undo and redo go word by word, and their keys work in every field.
function byWord<Base extends new (...args: any[]) => TextareaRenderable>(base: Base) {
  return class extends base {
    override handleKeyPress(key: KeyEvent): boolean {
      if (pressed("undo", key)) return this.undo()
      if (pressed("redo", key)) return this.redo()
      return super.handleKeyPress(key)
    }

    override undo(): boolean {
      stepWord(
        this,
        () => super.undo(),
        () => super.redo(),
      )
      return true
    }

    override redo(): boolean {
      stepWord(
        this,
        () => super.redo(),
        () => super.undo(),
      )
      return true
    }
  }
}

// Where the cursor goes in the frame being drawn, when the renderer's own column for it is not the one on the screen.
let cursor: { x: number; y: number } | null = null

// OpenTUI starts a wrapped row with the space that did not fit on the row above. Such a row is drawn one column to the
// left, which hides that space, and the cursor and the mouse follow. The text stays as typed.
class TextField extends byWord(TextareaRenderable) {
  private byKeys = false

  // The columns each row on the screen moves to the left.
  private shifts(): number[] {
    const { lineStartCols, lineWraps } = this.editorView.getLineInfo()
    return lineStartCols.map((start, row) => (lineWraps[row] && this.getTextRange(start, start + 1) === " " ? 1 : 0))
  }

  protected override renderSelf(buffer: OptimizedBuffer): void {
    const shifts = this.shifts()
    if (!shifts.includes(1)) {
      super.renderSelf(buffer)
      return
    }
    const x = Math.trunc(this.screenX)
    const y = Math.trunc(this.screenY)
    for (let row = 0; row < this.height; row++) {
      const shift = shifts[row] ?? 0
      buffer.pushScissorRect(x, y + row, this.width, 1)
      // oxlint-disable-next-line no-underscore-dangle -- the colour in use now; the public ones are for one focus each
      if (shift) buffer.fillRect(x + this.width - 1, y + row, 1, 1, this._backgroundColor)
      buffer.drawEditorView(this.editorView, x - shift, y)
      buffer.popScissorRect()
    }
    const { visualRow, visualCol } = this.visualCursor
    if (this.focused && shifts[visualRow]) cursor = { x: x + Math.max(0, visualCol - 1), y: y + visualRow }
  }

  // The renderer hides only a cursor it placed itself.
  override blur(): void {
    if (this.focused) this.ctx.setCursorPosition(0, 0, false)
    super.blur()
  }

  // Selecting with the keys counts in the columns of the layout, the mouse in those on the screen.
  protected override updateSelectionForMovement(shiftPressed: boolean, isBeforeMovement: boolean): void {
    this.byKeys = true
    super.updateSelectionForMovement(shiftPressed, isBeforeMovement)
    this.byKeys = false
  }

  override onSelectionChanged(selection: Selection | null): boolean {
    if (!selection || this.byKeys) return super.onSelectionChanged(selection)
    const shifts = this.shifts()
    const inLayout = ({ x, y }: { x: number; y: number }) => ({
      x: x < this.x ? x : x + (shifts[y - Math.trunc(this.y)] ?? 0),
      y,
    })
    const moved = new Selection(this, inLayout(selection.anchor), inLayout(selection.focus), selection.behavior)
    moved.isActive = selection.isActive
    moved.isDragging = selection.isDragging
    moved.isStart = selection.isStart
    return super.onSelectionChanged(moved)
  }
}

export function extendTextFields(renderer: CliRenderer): void {
  extend({ input: byWord(InputRenderable), textarea: TextField })
  // The renderer places the cursor once the fields are drawn, so this comes after it.
  renderer.addPostProcessFn(() => {
    if (cursor) renderer.setCursorPosition(cursor.x + 1, cursor.y + 1)
    cursor = null
  })
}
