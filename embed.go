// Package scorekeeper embeds the built frontend so the whole application ships
// as one static binary.
package scorekeeper

import (
	"embed"
	"io/fs"
)

// web/dist is committed with a .gitkeep so this pattern always matches and the
// binary compiles before the frontend has ever been built.
//
//go:embed all:web/dist
var webDist embed.FS

// WebDist returns the frontend rooted at web/dist, or nil when the embed could
// not be resolved. The server answers with a plain "not built" page for a nil
// or index-less filesystem rather than serving a broken SPA.
func WebDist() fs.FS {
	sub, err := fs.Sub(webDist, "web/dist")
	if err != nil {
		return nil
	}
	return sub
}
