<!-- openaccess-guard-report -->
## 🛡️ OpenAccess Guard — Changes Requested (3 blocking regressions)

| Category | New Regressions | Resolved | Legacy (Unchanged) | Status |
|---|---:|---:|---:|---|
| **Knowledge Preservation** | 2 critical, 1 medium | 1 | 0 | ❌ Fail |
| **Accessibility (Tier 1 + 2)** | 1 high | 3 | 18 | ❌ Fail |
| **Documentation Integrity** | 0 | 0 | 2 | ✅ Pass |
| **Discoverability** | 0 | 0 | 0 | ✅ Pass |

### Blocking Issues (Fix or Retire Before Merge)

1. **Removed Page — `/courses/python/basics/`** (`critical`)
   * **Who is affected:** External bookmarks, search links, and 4 saved section anchors.
   * **Recommended fix (89% match → `/learn/python/introduction/`):**
     ```txt
     /courses/python/basics/*  /learn/python/introduction/:splat  301
     ```
2. **Missing Accessible Button Name — `/registration/`** (`high`)
   * **Who is affected:** Screen reader and voice-control users.
   * **Element:** `<button class="submit-icon">` (`registration/index.html:42`)
   * **Recommended fix:** Add visible text or `aria-label="Complete registration"`.

<details>
<summary>View 1 non-blocking warning & 4 resolved improvements</summary>
...
</details>

> ℹ️ Automated checks cannot certify full WCAG compliance. Review manual checklist in the uploaded HTML report artifact.
