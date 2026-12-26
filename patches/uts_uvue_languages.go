// Optional native lexer support for UTS / UVue in Huncrow.
//
// Copy this file into <huncrow-source>/internal/app/ and apply
// patches/huncrow-languages.patch, then rebuild Huncrow (`go build`).
// This is NOT required for the LSP plugin: the plugin already provides
// diagnostics, completion, hover, semantic tokens, formatting, etc.
// This patch only improves static (offline) lexical highlighting and
// status-bar language names without an LSP server running.

package app

import (
	"path"
	"strings"
	"sync"

	"github.com/egoist/mygo/ui/editor"
)

var (
	utsLangOnce  sync.Once
	utsLangValue *editor.Language
	uvueLangOnce sync.Once
	uvueLangValue *editor.Language
)

// utsTokenizer highlights UTS-specific built-in type/global aliases that
// MyGo's TypeScript tokenizer would otherwise treat as plain identifiers.
type utsTokenizer struct {
	base editor.Tokenizer
}

func (t utsTokenizer) Tokenize(line string, state uint64, tokens []editor.Token) ([]editor.Token, uint64) {
	n0 := len(tokens)
	tokens, next := t.base.Tokenize(line, state, tokens)
	start := 0
	for i := n0; i < len(tokens); i++ {
		end := tokens[i].End
		if start >= 0 && end <= len(line) && start < end &&
			(tokens[i].Kind == editor.TokenVariable || tokens[i].Kind == editor.TokenText) {
			switch line[start:end] {
			case "Int", "Float", "Double", "Long", "Short", "Byte", "Char",
				"UTSJSONObject", "UTSAndroid", "UTSiOS", "UTSHarmony", "uni", "uniCloud":
				tokens[i].Kind = editor.TokenKeyword
			}
		}
		start = end
	}
	return tokens, next
}

func utsLanguage() *editor.Language {
	utsLangOnce.Do(func() {
		ts := editor.LanguageFor("component.ts")
		if ts == nil {
			return
		}
		lang := *ts
		lang.Name = "UTS"
		lang.Extensions = []string{".uts"}
		lang.Filenames = nil
		lang.Interpreters = nil
		if ts.Tokenizer != nil {
			lang.Tokenizer = utsTokenizer{base: ts.Tokenizer}
		}
		utsLangValue = &lang
	})
	return utsLangValue
}

func uvueLanguage() *editor.Language {
	uvueLangOnce.Do(func() {
		// MyGo's Svelte tokenizer handles HTML tags, {{ }} / {...} expressions,
		// <script> and <style> blocks — the closest built-in match to .uvue SFC.
		markup := editor.LanguageFor("component.svelte")
		if markup == nil {
			markup = editor.LanguageFor("component.html")
		}
		if markup == nil {
			return
		}
		lang := *markup
		lang.Name = "UVue"
		lang.Extensions = []string{".uvue"}
		lang.Filenames = nil
		lang.Interpreters = nil
		uvueLangValue = &lang
	})
	return uvueLangValue
}

func isUTSPath(filePath string) bool {
	base := path.Base(strings.ReplaceAll(filePath, "\\", "/"))
	return strings.EqualFold(path.Ext(base), ".uts")
}

func isUVuePath(filePath string) bool {
	base := path.Base(strings.ReplaceAll(filePath, "\\", "/"))
	return strings.EqualFold(path.Ext(base), ".uvue")
}
