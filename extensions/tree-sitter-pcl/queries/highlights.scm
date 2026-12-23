; Highlights for PCL. Capture names follow nvim-treesitter / Helix / Zed.
; Later patterns win over earlier ones, so the generic ones come first.

; --- Names ----------------------------------------------------------------

(identifier) @variable

; ALL_CAPS names are persona identifiers (the lexer calls them PERSONA_ID).
((identifier) @constant
  (#match? @constant "^[A-Z][A-Z0-9_]*$"))

(property_name) @property
(object_key) @property
(type_reference (identifier) @type)
(type_parameter name: (identifier) @type)
(primitive_type) @type.builtin
(merge_mode) @constant.builtin
(input_output) @variable.builtin
(parameter name: (property_name) @variable.parameter)
; Contextual words decided lexically (ADR-043, ADR-044).
(param_keyword) @keyword
(slot_keyword) @keyword
(param_declaration name: (identifier) @variable.parameter)
(slot_declaration name: (identifier) @variable.parameter)
(slot_declaration shape: (identifier) @type)
(slot_declaration bound: (identifier) @property)

; --- Declarations ---------------------------------------------------------

(persona_declaration name: (identifier) @type)
(team_declaration name: (identifier) @type)
(workflow_declaration name: (identifier) @type)
(skill_declaration name: (identifier) @type)
(router_declaration name: (identifier) @type)
(state_machine_declaration name: (identifier) @type)
(interface_declaration name: (identifier) @type)
(type_declaration name: (identifier) @type)
(enum_declaration name: (identifier) @type)
(enum_member name: (identifier) @constant)
; `Review::Channel.Email`: an enum member named by its path (ADR-041 A).
(path_member) @constant
(capability_declaration name: (identifier) @function)
(function_declaration name: (identifier) @function)
(method_signature name: (property_name) @function.method)
(module_declaration name: (identifier) @module)

[
  "persona"
  "team"
  "workflow"
  "skill"
  "capability"
  "router"
  "interface"
  "enum"
  "type"
  "fn"
  "module"
] @keyword

(import_statement "import" @keyword.import)
(export_statement "export" @keyword.import)
(export_statement "default" @keyword.import)
(import_statement "from" @keyword.import)
(export_statement "from" @keyword.import)
(namespace_import "as" @keyword.import)
(import_specifier "as" @keyword.import)
(import_specifier "type" @keyword.import)

(extends_clause "extends" @keyword)
(implements_clause "implements" @keyword)
(requires_clause "requires" @keyword)
(interface_declaration "extends" @keyword)
(type_parameter ["extends"] @keyword)

(modifier) @keyword.modifier
(skills_block "skills" @keyword)
; A skills: [ … ] reference names a skill the loader resolves (ADR-081).
(skill_reference_list (skill_name) @module)
(constraints_block "constraints" @keyword)
(tags_block "tags" @keyword)
(weights_block "weights" @keyword)
(delegate_block "delegate" @keyword)
(steps_declaration "steps" @keyword)

; Words that are not lexer keywords but open a block or name a policy.
((property_name (identifier) @keyword)
  (#any-of? @keyword
    "verify" "providers" "gates" "on_violation" "on_stream" "on_failure"
    "when" "capabilities" "rules" "description" "instructions"
    "items" "category" "examples" "tools" "dependencies" "access"
    "audit_values" "subject" "request" "images" "route" "memory" "share" "retrieval" "meta" "cache"
    "approval" "role" "agent" "requester" "within" "arms" "assign_by" "seed"
    "calibration" "on_low_confidence" "table"))

; --- State machines (ADR-054) --------------------------------------------------

(state_machine_declaration "state_machine" @keyword)
(state_machine_initial "initial" @keyword)
(state_machine_final "final" @keyword)
(state_machine_bound "max_transitions" @keyword)
(state_machine_states "states" @keyword)
(state_machine_transitions "transitions" @keyword)
(state_machine_actions "on_transition" @keyword)
(state_declaration ["run" "outcomes"] @keyword)
(state_transition "on" @keyword)
(state_declaration name: (identifier) @constant)
(state_machine_initial state: (identifier) @constant)
(state_transition from: (identifier) @constant)
(state_transition to: (identifier) @constant)
(state_action from: (identifier) @constant)
(state_action to: (identifier) @constant)
(state_action capability: (identifier) @function.call)

; --- Approval and its deciders (ADR-031, ADR-038) -----------------------------

(approval_block "approval" @keyword)
(approval_default ["default" "within"] @keyword)
(approval_role "role" @keyword)
(approval_agent "agent" @keyword)
(approval_agent persona: (identifier) @type)
(approval_requester) @keyword
(approval_target) @keyword
(approval_entry "within" @keyword)
(approval_entry name: (identifier) @function)

; --- Resource access (ADR-015) --------------------------------------------------

(access_block "access" @keyword)
(access_subject ["subject" "verified_by"] @keyword)
(access_audit "audit_values" @keyword)
(access_kind) @type.builtin
(access_rule ["allow" "deny" "read" "write" "resolve_with" "as"] @keyword)
(access_predicate) @function.builtin
(access_setting name: (identifier) @property)
(access_range ".." @operator)

; --- Workflow expressions ---------------------------------------------------

(workflow_conditional ["if" "then" "else"] @keyword.conditional)
(workflow_loop ["loop" "times" "while" "until" "for" "in"] @keyword.repeat)
(workflow_merge "merge" @keyword)
(workflow_jump ["break" "continue"] @keyword)
(workflow_reference (identifier) @type)
(workflow_call (identifier) @function.call)
((workflow_call (identifier) @function.builtin)
  (#any-of? @function.builtin "gate" "route" "approval"))

(workflow_binary operator: _ @operator)
(workflow_feedback "<->" @operator)

; --- Expressions ------------------------------------------------------------

(call_expression function: (identifier) @function.call)
(call_expression
  function: (member_expression property: (object_key) @function.method.call))
(named_argument name: (object_key) @variable.parameter)
(spawn_expression "x" @keyword.operator)

(if_expression ["if" "then" "else"] @keyword.conditional)
(match_expression "match" @keyword.conditional)
(match_case "if" @keyword.conditional)

(unary_expression operator: _ @operator)
(binary_expression operator: _ @operator)
(comparison_operator) @operator

[
  "and" "or" "not" "is" "in" "instanceof" "typeof" "keyof" "infer"
  "new" "await" "readonly"
] @keyword.operator

; ADR-025 refuses these in a declarative file; highlighting them as keywords
; keeps a legacy body readable while the language server reports the error.
(refused_keyword) @keyword

; --- Lifecycle hooks (ADR-027) -------------------------------------------------

(hook_declaration "@" @attribute)
(hook_name) @attribute
(hook_declaration
  (parameter_list (parameter name: (property_name) @function.call)))
(persona_property "persona" @property)

; --- Literals ---------------------------------------------------------------

(string) @string
(template_string) @string
(template_chars) @string
(template_substitution "${" @punctuation.special "}" @punctuation.special)
(template_substitution name: (identifier) @constant)
(const_declaration name: (identifier) @constant)
(number) @number
(duration) @number
(boolean) @boolean
(null) @constant.builtin

(doc_comment) @comment.documentation
(comment) @comment

; --- Punctuation ------------------------------------------------------------

["(" ")" "[" "]" "{" "}"] @punctuation.bracket
["," ";" ":" "."] @punctuation.delimiter

[
  "->" "=>" "=" "..." "?" "?." "??"
] @operator
