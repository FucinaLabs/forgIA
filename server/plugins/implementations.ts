import {
  startImplementationScheduler,
  stopImplementationScheduler,
} from "../domains/implementations/scheduler";

export default defineNitroPlugin((nitro) => {
  startImplementationScheduler();
  nitro.hooks.hook("close", () => {
    stopImplementationScheduler();
  });
});
