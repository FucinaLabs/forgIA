<script setup lang="ts">
const { tx } = useAppLocale();
const { project, client } = useNavigationContext();
const { projectLink } = useProjectNavigation();
const { identity } = useIdentity();
const clientBlock = useTemplateRef<HTMLDivElement>("clientBlock");
const projectBlock = useTemplateRef<HTMLDivElement>("projectBlock");
</script>
<template>
  <nav
    :aria-label="tx('Percorso corrente')"
    class="flex min-w-0 flex-1 items-center ds-gap-compact"
  >
    <div class="flex shrink-0 items-center self-stretch ds-gap-compact">
      <NavigationRecentPages />
      <div class="self-stretch ds-divider-end ds-border" aria-hidden="true" />
    </div>
    <ol
      class="flex min-w-0 flex-1 flex-wrap items-start ds-gap-x-related ds-gap-y-compact"
    >
      <li class="min-w-0 max-w-full">
        <span
          class="block ds-type-metadata leading-tight ds-font-normal ds-text-muted"
          >{{ tx("Organizzazione") }}</span><OrganizationSelect />
      </li>
      <template v-if="client">
        <li aria-hidden="true" class="self-end ds-pb-compact ds-text-muted">
          /
        </li>
        <li class="min-w-0 max-w-full">
          <span
            class="block ds-type-metadata leading-tight ds-font-normal ds-text-muted"
            >{{ tx("Cliente") }}</span
          >
          <div
            ref="clientBlock"
            class="flex ds-min-h-control items-center ds-gap-related"
          >
            <AppResourceLogo
              v-if="
                client.hasPhoto &&
                identity?.capabilities.includes('clients.view')
              "
              kind="clients"
              :id="client.id"
              :name="client.name"
              :has-photo="true"
              :revision="client.revision || 0"
              size="xs"
            />
            <NuxtLink
              v-if="identity?.capabilities.includes('clients.view')"
              :to="`/clients/${client.id}`"
              :title="client.name"
              class="ds-link ds-max-w-label truncate ds-type-body ds-font-medium xl:ds-max-w-picker"
              >{{ client.name }}</NuxtLink><span
              v-else
              class="ds-max-w-label truncate ds-type-body ds-font-medium xl:ds-max-w-picker"
              >{{ client.name }}</span
            ><NavigationResourcePicker
              v-if="identity?.capabilities.includes('clients.view')"
              kind="client"
              :reference="clientBlock || undefined"
            />
          </div>
        </li>
        <template v-if="project">
          <li aria-hidden="true" class="self-end ds-pb-compact ds-text-muted">
            /
          </li>
          <li class="min-w-0 max-w-full">
            <span
              class="block ds-type-metadata leading-tight ds-font-normal ds-text-muted"
              >{{ tx("Progetto") }}</span
            >
            <div
              ref="projectBlock"
              class="flex ds-min-h-control items-center ds-gap-related"
            >
              <AppResourceLogo
                v-if="project.hasPhoto"
                kind="projects"
                :id="project.id"
                :name="project.name"
                :has-photo="true"
                :revision="project.revision"
                size="xs"
              />
              <NuxtLink
                :to="projectLink(project.id)"
                :title="project.name"
                class="ds-link ds-max-w-label truncate ds-type-body ds-font-medium xl:ds-max-w-picker"
                aria-current="page"
                >{{ project.name }}</NuxtLink><NavigationResourcePicker
                kind="project"
                :client-id="client.id"
                :reference="projectBlock || undefined"
              />
            </div>
          </li>
        </template>
      </template>
    </ol>
  </nav>
</template>
