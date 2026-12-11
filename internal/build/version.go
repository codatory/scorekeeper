// Package build carries the identity the linker stamped into this binary.
package build

// Version is what `git describe --tags --always --dirty` reported when this
// binary was compiled: the tag on a release tree, the tag plus the commits
// since it in between, `-dirty` when built from uncommitted work. It is "dev"
// when the build could not ask git at all -- a source export, or a container
// build with .git kept out of the context -- which is the honest answer there.
//
// Set at link time; see LDFLAGS in the Makefile and the build binaries step in
// .github/workflows/release.yml. Nothing assigns to it at runtime, so a test
// cannot swap the value out from under a handler: the server copies it into
// server.Options.Version once at New.
var Version = "dev"
