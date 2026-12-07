# Documentation index

**Generated from the files that exist.** Last rebuilt: 2026-10-16.

> This page used to list **146 links, 86 of which pointed at nothing** —
> an `api/` reference, a `GOVERNANCE/` directory, a `SPEC/` directory, a
> `test/` tree and a dozen guides, none of which exist. An index is the
> one document whose entire job is to be true about what exists, so this
> one is now generated from the tree and guarded by
> `tests/docs/links-resolve.test.ts`.

Start with **[README.md](README.md)**.

## Top level

- **[PCL Integration with AI Platforms](AI_PLATFORM_INTEGRATION.md)** — This guide shows how to integrate PCL with various AI platforms and assistants.
- **[PCL Build System & Package Manager](BUILD-SYSTEM.md)** — The PCL Build System provides a comprehensive solution for managing PCL projects, including:
- **[Claude Quick Reference Card for PCL](CLAUDE-QUICK-REFERENCE.md)**
- **[PCL Copilot Quick Reference Card](COPILOT-QUICK-REFERENCE.md)**
- **[PCL Core Concepts](CORE_CONCEPTS.md)** — pcl
- **[PCL Features](FEATURES.md)** — - ✅ Parse PCL files to AST
- **[Governance Model for PCL Skills](GOVERNANCE_MODEL.md)** — A governance model for AI personas using the PCL Standard Library: the controls PCL enforces today and the intent behind the rest.
- **[How PCL Works: Architecture & Internals](HOW_PCL_WORKS.md)** — 1. Overview
- **[PCL Installation Guide](INSTALLATION.md)** — bash
- **[PCL MCP Integration Guide](MCP_INTEGRATION_GUIDE.md)** — PCL integrates with the Model Context Protocol (MCP) to expose personas, teams, and workflows as tools and resources for IDE clients…
- **[Memory & Context Management Guide](MEMORY_CONTEXT.md)** — 1. Overview
- **[PCL Observability Guide](OBSERVABILITY.md)** — 1. Overview
- **[PCL Documentation Organization](ORGANIZATION.md)** — This document describes the organization of PCL documentation to make it easy to find what you need.
- **[Persona Building Guide](PERSONA_BUILDING_GUIDE.md)** — A guide for designing AI personas with the standard library's 213 expert
- **[PCL Production Readiness Status](PRODUCTION-READINESS.md)** — PCL has solid architectural foundations, extensive documentation and a large
- **[PCL Project Structure](PROJECT-STRUCTURE.md)** — This document describes the organization of the PCL project directory.
- **[PCL Provider System](PROVIDERS.md)** — The PCL Provider System enables seamless integration with multiple AI model providers (Anthropic, OpenAI, Google, etc.) through a…
- **[PCL Quick Start](QUICK_START.md)** — Every command and every snippet on this page was run against this version of
- **[PCL and the standards it follows](STANDARDS-COMPLIANCE.md)** — PCL implements industry-standard practices for error handling, observability
- **[VS Code Configuration Guide for PCL](VSCODE_SETUP.md)** — This directory contains VS Code workspace configuration for optimal development experience with PCL (Persona Control Language).

## Reference — the language itself

- **[PCL command reference](reference/COMMANDS.md)** — A command is an operation on a live runtime: it activates a persona,
- **[PCL Error Code Reference](reference/ERROR-CODES.md)** — This document provides a comprehensive reference for all error and warning codes in the PCL (Persona Control Language) compiler.
- **[PCL Language Reference](reference/LANGUAGE.md)** — 1. Lexical Grammar
- **[Persona definition formats](reference/PERSONA-FORMATS.md)** — A persona can be written in .pcl, .yaml / .yml, .json or
- **[PCL Syntax — quick reference](reference/SYNTAX.md)** — A .pcl file is a sequence of declarations. Order does not matter: a persona

## Guides

- **[Access control: what a persona may touch](guides/ACCESS-CONTROL.md)** — PCL governs a resource only when it is a capability argument typed as a resource: `access { }`, default deny, decided before the handler runs.
- **[Composition and inheritance: sharing a persona's governed parts](guides/COMPOSITION.md)** — PCL has two ways to share, and they do different jobs:
- **[Editor Support for PCL](guides/EDITORS.md)** — PCL files get the same help in every editor, because every editor talks to the same server: `pcl-lsp`.
- **[PCL Event System Guide](guides/EVENT-SYSTEM.md)** — The PCL runtime emits a single, typed RuntimeEvent union covering persona,
- **[Getting Started with PCL (Current Features)](guides/GETTING-STARTED-CURRENT.md)** — PCL is currently in Phase 1 completion with these working features:
- **[Getting Started with PCL](guides/GETTING-STARTED.md)** — 1. What is PCL?
- **[Governed Execution: Host Integration Guide](guides/GOVERNED-EXECUTION.md)** — This guide shows how a host application runs PCL workflows whose progress
- **[Grammar Update Guide for PCL Contributors](guides/GRAMMAR-UPDATES.md)** — This guide explains when and how to update the PCL grammar when adding new language features.
- **[Hot reload and persona swapping](guides/HOT-RELOAD.md)** — Edit a persona file, save it, and keep the conversation. A swap replaces what the
- **[JSON File Backend - Database-Free Local Registry](guides/JSON-FILE-BACKEND.md)** — The JSON File Backend provides a simple, dependency-free way to persist your PCL registry locally without requiring PostgreSQL or SQLite.
- **[Migration Guide: Bounded Feedback Loops and Verified Constraints](guides/MIGRATION-BOUNDED-FEEDBACK-LOOPS.md)** — This release makes two guarantees explicit that PCL previously implied without
- **[Migration Guide: Re-signing for AST Version 2](guides/SIGNATURE-MIGRATION.md)** — Every signature made before interface `fn` inheritance fails as "re-sign"; `pcl sign --migrate` re-signs it with the original signer's keys.
- **[Multi-Language Integration Guide](guides/MULTI-LANGUAGE.md)** — PCL is a language-agnostic persona definition system. While it's written in TypeScript, you can use PCL-defined personas in any…
- **[Quick Start - Local Development (No Database Required!)](guides/QUICK-START-LOCAL.md)** — Get started with PCL registry in under 1 minute - no database installation needed!
- **[PCL Registry Usage Guide](guides/REGISTRY-USAGE.md)** — Complete guide to using the PCL Registry System for managing AI personas, teams, workflows, and skills.
- **[Testing Architecture: scripts/ vs tests/](guides/TESTING-ARCHITECTURE.md)** — - Unit tests (.test.ts) - Test individual components
- **[VS Code Setup Guide for PCL Development](guides/VSCODE-SETUP.md)** — Complete guide to configuring Visual Studio Code for optimal PCL development experience.

## API

- **[PCL Code Generator API Documentation](api/CODEGEN.md)** — The PCL code generator transforms validated AST into various output formats. It supports multiple languages and use cases through a…
- **[Events API Reference](api/EVENTS.md)** — Complete reference for the PCL Runtime event system: the RuntimeEvent union
- **[PCL Parser API Documentation](api/PARSER.md)** — The PCL parser is a hand-written recursive descent parser that transforms PCL source code into an Abstract Syntax Tree (AST). It…
- **[PCL Registry System Architecture](api/REGISTRY-ARCHITECTURE.md)** — The PCL Registry System is a multi-backend storage and retrieval system for personas, teams, workflows,…
- **[PCL Registry System v2.0](api/REGISTRY-SYSTEM.md)** — The PCL Registry System is a production-ready, multi-backend storage solution for managing personas, teams, workflows, and skills. It…
- **[PCL Semantic Analyzer API Documentation](api/SEMANTIC.md)** — The PCL semantic analyzer performs type checking, symbol resolution, and constraint validation on parsed AST. It ensures programs are…

## Skills

- **[Agent Skills Specification Compatibility](skills/AGENT-SKILLS-COMPATIBILITY.md)** — PCL is fully compatible with the Agent Skills specification, enabling PCL personas to use skills from the broader AI agent ecosystem.
- **[Claude Code Skill Compatibility](skills/CLAUDE-CODE-COMPATIBILITY.md)** — PCL Skills are designed to be fully compatible with Claude Code's SKILL.md format, allowing seamless integration between both systems.
- **[PCL Skills CLI - Complete Usage Guide](skills/CLI-USAGE.md)** — The PCL Skills CLI provides comprehensive command-line tools for managing skills in both Agent Skills and Claude Code formats. Import,…
- **[PCL Skill Authoring Guide](skills/SKILL-AUTHORING-GUIDE.md)** — 1. Introduction
- **[Skill Composition Patterns](skills/SKILL-COMPOSITION-PATTERNS.md)** — 1. Introduction
- **[Publishing a skill](skills/SKILL-PUBLISHING.md)** — What pcl skill publish checks and stores, the registries it publishes to, and the checks to run first.
- **[Skills Integration Guide](skills/SKILLS_INTEGRATION_GUIDE.md)** — Complete guide for integrating and using skills from the PCL Standard Library in your AI personas.
- **[Skill Runtime System](skills/SKILL_RUNTIME.md)** — Complete guide to PCL's skill runtime system - loading, compiling, merging, and executing skills with personas.

## Quick reference

- **[PCL Build System - Quick Reference](quickref/BUILD-QUICK-REF.md)** — bash
- **[🚀 Quick Start Guide](quickref/QUICKSTART.md)** — This guide will walk you through installing PCL, writing your first persona, and running it through the compiler.
- **[PCL Skills CLI - Quick Reference](quickref/SKILLS-CLI-QUICK-REF.md)** — bash

## MCP integration

- **[Model Context Protocol (MCP) Integration](mcp/README.md)** — PCL now supports the Model Context Protocol (MCP), enabling seamless integration with Claude Code, Cursor, VS Code, and other…
- **[Claude Code Integration Guide](mcp/claude-code-integration.md)** — Connect PCL personas to Claude Code via the Model Context Protocol (MCP).

## changelog

- **[Changelog - 2026-01-18](changelog/CHANGELOG-2026-01-18.md)** — Successfully implemented and fixed a zero-dependency JSON File backend for the PCL registry system, making it possible to use the…

## examples/skills/python-expert

- **[Python Expert](examples/skills/python-expert/SKILL.md)** — You are an expert Python developer with deep knowledge of Python 3.10+ features, standard library best practices, and modern development…

## providers

- **[PCL Providers Guide](providers/README.md)** — Complete guide to using AI providers in PCL (Persona Configuration Language).
- **[Provider Examples](providers/examples.md)** — Complete working examples for all PCL providers.
- **[Migration Guide: Provider System Updates](providers/migration.md)** — Guide for upgrading to PCL's enhanced provider system with 8 providers and advanced features.
- **[Provider Quick Reference](providers/quick-reference.md)** — Fast reference for PCL provider usage.
- **[Provider Troubleshooting Guide](providers/troubleshooting.md)** — Solutions to common issues when using PCL providers.

## registry

- **[🎉 Database-Free PCL Registry - Complete Guide](registry/DATABASE-FREE-REGISTRY.md)** — We created a JSON File Backend that stores everything in a simple, human-readable JSON file.
- **[PCL Registry - Quick Reference](registry/REGISTRY-CHEATSHEET.md)** — bash
- **[PCL Registry CLI - Test Results](registry/TEST-RESULTS.md)** — Successfully tested the database-free PCL registry with the JSON File Backend!

## testing

- **[PCL Test Coverage Roadmap](testing/COVERAGE_ROADMAP.md)** — PCL has achieved Phase 1 milestone with 5,720 tests (5,507 passing - 96.3% pass rate) through systematic expansion in Sessions 5-10.…
- **[HTTP Utilities and Schemas Test Suite Summary](testing/HTTP_TESTS_SUMMARY.md)** — Comprehensive test coverage for HTTP utilities and schemas with 234 total tests across 5 test files.
- **[PCL Testing Status Report](testing/TESTING_STATUS.md)** — PCL has achieved production-grade test coverage with comprehensive testing across all major modules through a systematic expansion from…
- **[Test Coverage Improvements - Parser & Compiler Modules](testing/TEST_COVERAGE_IMPROVEMENTS.md)** — Comprehensive test suite created to improve coverage for parser, AST, semantic analysis, and code generation modules. 241 new tests have…
