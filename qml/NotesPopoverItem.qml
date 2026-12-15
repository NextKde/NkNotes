import QtQuick
import QtQuick.Controls
import Kos.Ui

// Menu rows highlight with the note theme yellow, the same colour the title
// and body selection use. LiquidPopoverItem hardcodes a neutral grey fill and
// inherits its text colour from the palette, so the app paints its own
// background and keeps dark text on the yellow.
LiquidPopoverItem {
    id: root
    NotesTokens { id: tokens }
    readonly property bool active: root.enabled && (root.highlighted || root.hovered || root.down)
    background: Rectangle {
        radius: 6
        color: root.active ? tokens.primaryYellow : "transparent"
    }
    contentItem: Text {
        text: root.text
        font: root.font
        color: root.active ? "#222222"
            : root.enabled ? AppTheme.text : AppTheme.disabledText
        elide: Text.ElideRight
        verticalAlignment: Text.AlignVCenter
    }
}
