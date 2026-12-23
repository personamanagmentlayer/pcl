; Scopes
(source_file) @local.scope
(module_declaration) @local.scope
(body) @local.scope
(function_declaration) @local.scope

; Definitions: a declaration's name is visible in the whole file, because a
; step may be declared after the workflow that names it.
(persona_declaration name: (identifier) @local.definition.type)
(team_declaration name: (identifier) @local.definition.type)
(workflow_declaration name: (identifier) @local.definition.type)
(skill_declaration name: (identifier) @local.definition.type)
(router_declaration name: (identifier) @local.definition.type)
(state_machine_declaration name: (identifier) @local.definition.type)
(interface_declaration name: (identifier) @local.definition.type)
(type_declaration name: (identifier) @local.definition.type)
(enum_declaration name: (identifier) @local.definition.type)
(capability_declaration name: (identifier) @local.definition.function)
(function_declaration name: (identifier) @local.definition.function)
(enum_member name: (identifier) @local.definition.constant)
(type_parameter name: (identifier) @local.definition.type)
(parameter name: (property_name) @local.definition.parameter)
(param_declaration name: (identifier) @local.definition.parameter)
(slot_declaration name: (identifier) @local.definition.parameter)
(import_specifier (identifier) @local.definition.import)
(namespace_import (identifier) @local.definition.import)

; References
(identifier) @local.reference
