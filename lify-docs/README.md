# Lify documentation

English | [中文](README.zh.md)

Start with the [product requirements and desktop baseline](product/requirements.md). For enterprise development, see the [phased delivery plan](plans/enterprise-plan.md) for tasks and acceptance criteria. To run the current client, follow the [local development guide](engineering/development.md).

## Documentation index

| Category | Document | Scope |
| --- | --- | --- |
| Product requirements | [Enterprise requirements](product/requirements.md) | Product goals, desktop startup baseline and results |
| Technical design | [Intranet environments and distribution](design/environments.md) | Direct IP access, build targets, application isolation and updates |
| Technical design | [Enterprise accounts and administration](design/enterprise-account.md) | Portal sign-in, account switching, permissions and model access |
| Planning | [Phased delivery plan](plans/enterprise-plan.md) | Delivery order, pilot acceptance, rollout and rollback |
| Planning | [Enterprise handoff](plans/enterprise-handoff.md) | Phase 1 step 2 checkpoint, verification scope and next steps |
| Engineering | [Local development](engineering/development.md) | Data directories, builds, startup and PR checks |
| Engineering | [Upstream sync](engineering/upstream-sync.md) | Updating master, testing the sync branch and merging into dev |
| Branding | [Application icons and logo artwork](logo/README.md) | Source files, usage and asset generation |

## Adding and maintaining documents

- Keep product scope and acceptance goals in `product/`, technical designs in `design/`, and delivery order and progress in `plans/`.
- Put development and maintenance procedures in `engineering/` and artwork and generation instructions in `logo/`. Identify proposed features at the start of each design.
- Update this index and incoming links when adding or moving a page. Maintain each rule in one place and link to its section elsewhere.
- Keep Lify content here. See [upstream documentation](../docs/) for shared topics.
