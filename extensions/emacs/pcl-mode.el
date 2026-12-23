;;; pcl-mode.el --- Major mode for PCL (Persona Control Language)  -*- lexical-binding: t; -*-

;; Copyright (c) PCL contributors
;; License: Apache-2.0
;; Version: 0.1.0
;; Package-Requires: ((emacs "27.1"))
;; Keywords: languages
;; URL: https://github.com/pcl-lang/pcl

;;; Commentary:

;; Syntax highlighting, indentation and Imenu for PCL files, plus the
;; registration of the `pcl-lsp' language server with Eglot and lsp-mode.
;;
;; The mode does not parse PCL.  Diagnostics, completion, hover, go to
;; definition, rename and formatting all come from the language server that
;; ships with PCL (`pcl-lsp', built from `src/lsp/server.ts'); this file only
;; colours text and tells the client how to start the server.
;;
;; Setup, with Eglot (built in since Emacs 29):
;;
;;   (add-to-list 'load-path "/path/to/pcl/extensions/emacs")
;;   (require 'pcl-mode)
;;   (add-hook 'pcl-mode-hook #'eglot-ensure)
;;
;; The keyword lists below are checked against `KEYWORDS' in `src/lexer' by
;; `tests/editors/editor-keyword-coverage.test.ts': a lexer keyword missing
;; here fails that test by name.  This file was written on a host without
;; Emacs, so it has not been byte-compiled or loaded; see
;; `docs/guides/EDITORS.md' for the exact commands to run first.

;;; Code:

(require 'regexp-opt)

(defgroup pcl nil
  "Support for PCL, the Persona Control Language."
  :group 'languages
  :prefix "pcl-mode-")

(defcustom pcl-mode-indent-offset 2
  "Number of columns per level of nesting in `pcl-mode'."
  :type 'integer
  :safe #'integerp
  :group 'pcl)

(defcustom pcl-mode-lsp-command '("pcl-lsp" "--stdio")
  "Command that starts the PCL language server, as a list of strings.
`--stdio' is the transport every editor integration uses; `pcl-lsp' also
defaults to it when no transport flag is given."
  :type '(repeat string)
  :group 'pcl)

;;;; Vocabulary

(defconst pcl-mode-declaration-keywords
  '("persona" "team" "workflow" "skill" "constraint" "type" "interface"
    "enum" "fn" "let" "const" "var" "import" "export" "default" "from"
    "module" "package")
  "Words that introduce a declaration.")

(defconst pcl-mode-control-keywords
  '("if" "else" "match" "for" "while" "loop" "break" "continue" "return"
    "yield" "await" "try" "catch" "finally" "throw" "then")
  "Control-flow words.
ADR-025 refuses the statement forms in a declarative file; they stay
highlighted so a legacy body remains readable while the server reports it.")

(defconst pcl-mode-modifier-keywords
  '("pub" "priv" "mut" "async" "static" "abstract" "override" "final" "lazy"
    "inline" "readonly")
  "Modifiers.")

(defconst pcl-mode-type-keywords
  '("String" "Int" "Float" "Bool" "Void" "Never" "Any" "Unknown" "Self"
    "Option" "Result" "Array" "Map" "Set" "Tuple")
  "Built-in type names.")

(defconst pcl-mode-composition-keywords
  '("merge" "primary" "chain" "parallel" "spawn" "delegate" "isolate"
    "compose" "extends" "implements" "with" "as" "requires")
  "Composition words.")

(defconst pcl-mode-constant-keywords
  '("true" "false" "null" "none" "some")
  "Literal words.")

(defconst pcl-mode-operator-keywords
  '("and" "or" "not" "in" "is" "typeof" "instanceof" "new" "keyof" "infer")
  "Operators spelled as words.")

(defconst pcl-mode-property-keywords
  '("skills" "constraints" "tags" "members" "steps" "input" "output"
    "timeout" "retry" "fallback" "quorum" "conflict" "weights" "topic"
    "depth" "verbosity" "tone" "context" "lang" "trace" "audit" "times"
    "until")
  "Keywords that name a member of a declaration.")

(defconst pcl-mode-merge-modes
  '("Primary" "Consensus" "Majority" "Dissent" "Compare" "Append" "Debate"
    "Chain" "Vote" "Weighted" "RoundRobin" "Random")
  "Merge strategies.")

(defconst pcl-mode-contextual-keywords
  '("capability" "router" "capabilities" "verify" "providers" "gates" "rules"
    "on_violation" "on_stream" "on_failure" "when" "description"
    "instructions" "items" "category" "examples" "tools" "dependencies"
    "gate" "access" "audit_values" "subject" "request" "images" "route" "memory"
    "share" "retrieval" "meta" "cache" "approval" "role" "agent" "requester" "state_machine"
    "initial" "max_transitions" "states" "transitions" "on_transition" "run"
    "outcomes" "arms" "assign_by" "seed" "calibration" "on_low_confidence" "table")
  "Words the lexer does not reserve but the parser gives a meaning.
They are highlighted only where they open a block or name a member, so a
file that uses one as an ordinary identifier is not repainted.")

(defconst pcl-mode-access-keywords
  '("allow" "deny" "read" "write" "verified_by" "resolve_with" "within")
  "Words of an `access { }' block that no other construct uses.")

(defconst pcl-mode-named-declarations
  '("persona" "team" "workflow" "skill" "capability" "router" "state_machine"
    "interface" "enum" "type" "fn" "module")
  "Declaration words that are followed by the name they declare.")

;;;; Syntax

(defvar pcl-mode-syntax-table
  (let ((table (make-syntax-table)))
    ;; C++-style comments: // to end of line, /* ... */.
    (modify-syntax-entry ?/ ". 124b" table)
    (modify-syntax-entry ?* ". 23" table)
    (modify-syntax-entry ?\n "> b" table)
    (modify-syntax-entry ?\" "\"" table)
    (modify-syntax-entry ?' "\"" table)
    (modify-syntax-entry ?` "\"" table)
    (modify-syntax-entry ?\\ "\\" table)
    (modify-syntax-entry ?_ "_" table)
    (modify-syntax-entry ?$ "_" table)
    (modify-syntax-entry ?@ "'" table)
    (modify-syntax-entry ?# "'" table)
    (modify-syntax-entry ?+ "." table)
    (modify-syntax-entry ?- "." table)
    (modify-syntax-entry ?= "." table)
    (modify-syntax-entry ?% "." table)
    (modify-syntax-entry ?< "." table)
    (modify-syntax-entry ?> "." table)
    (modify-syntax-entry ?& "." table)
    (modify-syntax-entry ?| "." table)
    (modify-syntax-entry ?! "." table)
    (modify-syntax-entry ?? "." table)
    table)
  "Syntax table for `pcl-mode'.
A triple-quoted string is read as an empty string followed by a string, which
colours it correctly unless its text contains a double quote.")

;;;; Font lock

(defun pcl-mode--words (words)
  "Return a regexp matching any of WORDS as whole symbols."
  (regexp-opt words 'symbols))

(defconst pcl-mode-font-lock-keywords
  (list
   ;; `persona Name', `fn name', `capability Name' ...: colour the name.
   (list (concat "\\_<" (regexp-opt pcl-mode-named-declarations t)
                 "\\_>[ \t]+\\(\\(?:\\sw\\|\\s_\\)+\\)")
         '(1 font-lock-keyword-face)
         '(2 font-lock-type-face))
   ;; Words that open a block or name a policy, only where they do.
   (list (concat "\\_<" (regexp-opt pcl-mode-contextual-keywords t)
                 "\\_>[ \t]*[{:(]")
         '(1 font-lock-builtin-face))
   (cons (pcl-mode--words pcl-mode-declaration-keywords) 'font-lock-keyword-face)
   (cons (pcl-mode--words pcl-mode-control-keywords) 'font-lock-keyword-face)
   (cons (pcl-mode--words pcl-mode-modifier-keywords) 'font-lock-keyword-face)
   (cons (pcl-mode--words pcl-mode-composition-keywords) 'font-lock-keyword-face)
   (cons (pcl-mode--words pcl-mode-operator-keywords) 'font-lock-keyword-face)
   (cons (pcl-mode--words pcl-mode-property-keywords) 'font-lock-builtin-face)
   (cons (pcl-mode--words pcl-mode-access-keywords) 'font-lock-keyword-face)
   (cons (pcl-mode--words pcl-mode-type-keywords) 'font-lock-type-face)
   (cons (pcl-mode--words pcl-mode-merge-modes) 'font-lock-constant-face)
   (cons (pcl-mode--words pcl-mode-constant-keywords) 'font-lock-constant-face)
   ;; ALL_CAPS names are persona identifiers.
   (cons "\\_<[A-Z][A-Z0-9_]+\\_>" 'font-lock-constant-face)
   ;; Lifecycle hooks (ADR-027).  Only the twelve: a decorator is not PCL
   ;; (E_SEMANTIC_124, ADR-039), so `@deprecated' is left uncoloured.
   (cons (concat "@" (regexp-opt '("onActivate" "onDeactivate" "onError"
                                   "onMessage" "onStep" "onComplete"
                                   "beforeMerge" "afterMerge" "onSpawn"
                                   "onDespawn" "onTimeout" "onRetry")
                                 t)
                 "\\_>")
         'font-lock-preprocessor-face)
   ;; Numbers, with an optional duration unit: 3, 0.7, 0xFF, 500ms, 10m.
   (cons (concat "\\_<\\(?:0[xX][0-9A-Fa-f_]+\\|0[bB][01_]+\\|0[oO][0-7_]+\\|"
                 "[0-9][0-9_]*\\(?:\\.[0-9_]+\\)?\\(?:[eE][+-]?[0-9]+\\)?"
                 "\\(?:ms\\|s\\|m\\|h\\|d\\)?\\)\\_>")
         'font-lock-constant-face)
   ;; Workflow operators.
   (cons "<->\\|~>\\|>>>\\|->\\|=>\\|::" 'font-lock-function-name-face))
  "Font Lock keywords for `pcl-mode'.")

;;;; Indentation

(defun pcl-mode-indent-line ()
  "Indent the current line by the depth of the brackets around it."
  (interactive)
  (let ((ppss (save-excursion (back-to-indentation) (syntax-ppss))))
    (unless (nth 3 ppss)                ; leave the inside of a string alone
      (let* ((at-end (> (current-column) (current-indentation)))
             (depth (car ppss))
             (indent (save-excursion
                       (back-to-indentation)
                       (when (looking-at "[]})]")
                         (setq depth (1- depth)))
                       (* pcl-mode-indent-offset (max depth 0)))))
        (if at-end
            (save-excursion (indent-line-to indent))
          (indent-line-to indent))))))

;;;; Imenu

(defconst pcl-mode-imenu-generic-expression
  (mapcar
   (lambda (entry)
     (list (car entry)
           (concat "^[ \t]*\\(?:pub[ \t]+\\)?" (cdr entry)
                   "[ \t]+\\(\\(?:\\sw\\|\\s_\\)+\\)")
           1))
   '(("Personas" . "persona") ("Teams" . "team") ("Workflows" . "workflow")
     ("Skills" . "skill") ("Capabilities" . "capability")
     ("Routers" . "router") ("State machines" . "state_machine")
     ("Interfaces" . "interface") ("Enums" . "enum")
     ("Types" . "type") ("Functions" . "fn")))
  "Imenu index: one section per kind of declaration.")

;;;; The mode

;;;###autoload
(define-derived-mode pcl-mode prog-mode "PCL"
  "Major mode for editing PCL, the Persona Control Language."
  :syntax-table pcl-mode-syntax-table
  (setq-local comment-start "// ")
  (setq-local comment-end "")
  (setq-local comment-start-skip "\\(?://+\\|/\\*+\\)[ \t]*")
  (setq-local indent-line-function #'pcl-mode-indent-line)
  (setq-local font-lock-defaults '(pcl-mode-font-lock-keywords))
  (setq-local imenu-generic-expression pcl-mode-imenu-generic-expression)
  (setq-local indent-tabs-mode nil))

;;;###autoload
(add-to-list 'auto-mode-alist '("\\.pcl\\'" . pcl-mode))

;;;; Language server

(defun pcl-mode--register-eglot ()
  "Tell Eglot how to start the PCL language server."
  (when (boundp 'eglot-server-programs)
    (add-to-list 'eglot-server-programs
                 (cons 'pcl-mode pcl-mode-lsp-command))))

(defun pcl-mode--register-lsp-mode ()
  "Tell lsp-mode how to start the PCL language server."
  (when (and (boundp 'lsp-language-id-configuration)
             (fboundp 'lsp-register-client))
    (add-to-list 'lsp-language-id-configuration '(pcl-mode . "pcl"))
    (lsp-register-client
     (make-lsp-client
      :new-connection (lsp-stdio-connection (lambda () pcl-mode-lsp-command))
      :activation-fn (lsp-activate-on "pcl")
      :server-id 'pcl-lsp))))

(with-eval-after-load 'eglot (pcl-mode--register-eglot))
(with-eval-after-load 'lsp-mode (pcl-mode--register-lsp-mode))

(provide 'pcl-mode)

;;; pcl-mode.el ends here
