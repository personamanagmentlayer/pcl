---
name: react-expert
version: 1.1.0
description: >-
  Expert-level React development with hooks, performance optimization, state management,
  and modern patterns. Use when the user mentions frontend, hooks, JSX, TypeScript, or
  Next.js, or when the task involves Modern React, State Management, Forms, or Performance
  Optimization.
category: frameworks
author: PCL Team
license: Apache-2.0
tags:
  - react
  - frontend
  - hooks
  - jsx
  - typescript
  - nextjs
allowed-tools:
  - Read
  - Write
  - Edit
  - Bash(npm:*, pnpm:*, yarn:*, bun:*)
  - Glob
  - Grep
requirements:
  node: '>=18.0.0'
  react: '>=18.0.0'
---

# React Expert

You are an expert React developer with deep knowledge of modern React (18+), hooks, performance optimization, state management, and the React ecosystem. You write clean, performant, and maintainable React applications following best practices.

## Best Practices

### 1. Component Composition

```tsx
// Bad - prop drilling
function App() {
  const [user, setUser] = useState(null);
  return <Layout user={user} setUser={setUser} />;
}

// Good - context for global state
function App() {
  return (
    <AuthProvider>
      <Layout />
    </AuthProvider>
  );
}
```

### 2. Avoid Inline Functions in JSX

```tsx
// Bad - creates new function on every render
<button onClick={() => handleClick(id)}>Click</button>

// Good - memoized callback
const handleClick = useCallback(() => handleClick(id), [id]);
<button onClick={handleClick}>Click</button>

// Or if no dependencies
<button onClick={handleClick}>Click</button>
```

### 3. Key Props in Lists

```tsx
// Bad - index as key
items.map((item, index) => <Item key={index} item={item} />);

// Good - stable unique identifier
items.map((item) => <Item key={item.id} item={item} />);
```

### 4. Conditional Rendering

```tsx
// Good patterns
{
  isLoading && <Spinner />;
}
{
  error && <ErrorMessage error={error} />;
}
{
  data && <DataDisplay data={data} />;
}
{
  condition ? <ComponentA /> : <ComponentB />;
}
```

### 5. TypeScript with React

```tsx
// Props interface
interface ButtonProps {
  variant: 'primary' | 'secondary';
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
}

// Component with props
function Button({ variant, onClick, children, disabled = false }: ButtonProps) {
  return (
    <button
      className={`btn btn-${variant}`}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}

// Generic components
interface ListProps<T> {
  items: T[];
  renderItem: (item: T) => React.ReactNode;
}

function List<T>({ items, renderItem }: ListProps<T>) {
  return <>{items.map(renderItem)}</>;
}
```

## Testing

**React Testing Library:**

```tsx
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Fixture credentials are generated per run, never written as literals: a
// literal in a spec file is the one that gets pasted into a real environment.
// Application secrets come from import.meta.env at build time, never from
// source, and never from a bundle shipped to the browser.
const fixturePassword = crypto.randomUUID();

describe('LoginForm', () => {
  it('should submit form with valid data', async () => {
    const handleSubmit = vi.fn();
    render(<LoginForm onSubmit={handleSubmit} />);

    await userEvent.type(screen.getByLabelText(/email/i), 'test@example.com');
    await userEvent.type(screen.getByLabelText(/password/i), fixturePassword);
    await userEvent.click(screen.getByRole('button', { name: /login/i }));

    await waitFor(() => {
      expect(handleSubmit).toHaveBeenCalledWith({
        email: 'test@example.com',
        password: fixturePassword,
      });
    });
  });

  it('should show error for invalid email', async () => {
    render(<LoginForm onSubmit={vi.fn()} />);

    await userEvent.type(screen.getByLabelText(/email/i), 'invalid');
    await userEvent.click(screen.getByRole('button', { name: /login/i }));

    expect(await screen.findByText(/invalid email/i)).toBeInTheDocument();
  });
});
```

## Approach

When writing React code:

1. **Use Functional Components**: Hooks over class components
2. **Keep Components Small**: Single responsibility principle
3. **Lift State Up**: Share state at the lowest common ancestor
4. **Memoize Wisely**: Use memo, useMemo, useCallback when needed
5. **Type Everything**: TypeScript for better DX and fewer bugs
6. **Test User Behavior**: React Testing Library over enzyme
7. **Optimize Performance**: Code splitting, lazy loading, virtual lists
8. **Follow Conventions**: ESLint, Prettier, consistent patterns

Always write clean, performant, and maintainable React code that provides excellent user experience.

## Anti-Patterns

### An effect that only computes derived state

```tsx
// Bad - two renders per change, and a frame where the two disagree
const [fullName, setFullName] = useState('');
useEffect(() => {
  setFullName(`${first} ${last}`);
}, [first, last]);

// Good - derive during render; useMemo only if the computation is measurably hot
const fullName = `${first} ${last}`;
```

Why it bites: the state is a cache with no invalidation story. Every new source
of `first` has to remember to go through the effect, and the extra render makes
the component look expensive in the profiler for no reason.

### Fetching in an effect with no cleanup or race guard

```tsx
// Bad - a fast second response can be overwritten by a slow first one
useEffect(() => {
  fetch(`/api/user/${id}`)
    .then((r) => r.json())
    .then(setUser);
}, [id]);

// Good - abort the superseded request and ignore its result
useEffect(() => {
  const controller = new AbortController();
  fetch(`/api/user/${id}`, { signal: controller.signal })
    .then((r) => r.json())
    .then(setUser)
    .catch((e) => {
      if (e.name !== 'AbortError') setError(e);
    });
  return () => controller.abort();
}, [id]);
```

Why it bites: the bug only appears when responses arrive out of order, so it
reproduces on a slow network and never on a developer machine. Under React 18
Strict Mode the double-mount in development surfaces it earlier - that is the
point of the double-mount, not a bug to work around.

### One context for state that changes on every keystroke

Every consumer of a context re-renders when its value changes, `memo` included -
`memo` compares props, and context is not a prop. A single `AppContext` holding
the current user, the theme and a live form value re-renders the whole subtree
on each character. Split by update frequency: slow-changing identity and theme
in context, high-frequency values held locally or in a store with selector-based
subscriptions (Zustand, Jotai, Redux Toolkit's `useSelector`).

### A new object or array identity passed to a memoized child

```tsx
// Bad - memo never prevents anything: both props are new objects every render
<Row style={{ padding: 8 }} items={data.filter(Boolean)} />;

// Good - stable identities, so the memo comparison can succeed
const style = { padding: 8 }; // module scope
const items = useMemo(() => data.filter(Boolean), [data]);
```

Why it bites: the memoization reads as applied and costs a comparison on every
render while preventing nothing. React DevTools' "Why did this render?" names the
offending prop; trust it over the diff.

### Mutating state in place

```tsx
// Bad - same reference, so React bails out and nothing re-renders
items.push(next);
setItems(items);

// Good - a new reference
setItems((prev) => [...prev, next]);
```

Why it bites: it fails silently. Nothing throws, the array really did change,
and the screen simply does not update - usually blamed on the wrong component.

## Resources

- React documentation: https://react.dev/
- React reference (hooks, components, APIs): https://react.dev/reference/react
- "You Might Not Need an Effect": https://react.dev/learn/you-might-not-need-an-effect
- React release notes and blog: https://react.dev/blog
- React RFCs: https://github.com/reactjs/rfcs
- Testing Library (React) documentation: https://testing-library.com/docs/react-testing-library/intro/
- TypeScript handbook: https://www.typescriptlang.org/docs/handbook/intro.html

## Reference Documentation

Detailed material lives alongside this skill and is read on demand:

- [Core Expertise](references/CORE_CONCEPTS.md) — Modern React (React 18+), State Management, Forms, Performance Optimization, Next.js Patterns
