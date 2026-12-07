import { Lockup, Mark, Splash } from "./logo"

const docs = `### Overview
Brand assets: the lion mark, splash, and the lockup (mark + name).

Use Mark for compact spaces, Lockup for headers, Splash for hero sections.

### API
- \`Mark\`, \`Splash\`, and \`Lockup\` accept a CSS class for sizing. \`Splash\` also accepts a ref.

### Variants and states
- Multiple logo variants for different contexts.

### Behavior
- `Mark` and `Splash` are the lion image; `Lockup` is an SVG holding it and the name.

### Accessibility
- Provide title/aria-label when logos convey meaning.

### Theming/tokens
- Uses theme color tokens via CSS variables.

`

export default {
  title: "UI/Logo",
  id: "components-logo",
  component: Lockup,
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component: docs,
      },
    },
  },
}

export const Basic = {
  render: () => (
    <div style={{ display: "grid", gap: "16px", "align-items": "start" }}>
      <div>
        <div style={{ color: "var(--text-weak)", "font-size": "12px" }}>Mark</div>
        <Mark />
      </div>
      <div>
        <div style={{ color: "var(--text-weak)", "font-size": "12px" }}>Splash</div>
        <Splash class="h-[100px] w-20" />
      </div>
      <div>
        <div style={{ color: "var(--text-weak)", "font-size": "12px" }}>Lockup</div>
        <Lockup class="w-[200px]" />
      </div>
    </div>
  ),
}

export const CompactMark = { render: () => <Mark /> }

export const SplashMark = { render: () => <Splash class="h-[100px] w-20" /> }

export const HeaderLockup = { render: () => <Lockup class="w-[200px]" /> }
