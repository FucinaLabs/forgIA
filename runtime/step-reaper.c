// Linux only. Run before setpriv, under the supervisor identity. No file
// capabilities or setuid bit. Only the child reads the request on stdin.
#define _GNU_SOURCE
#include <errno.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

// Only 0 (success) and 1 (agent failure) authorize reuse of this worker.
// Any other exit, including a signal, requires PID namespace teardown.
enum { RETIRE = 125 };

static pid_t reap(int *status, int flags) {
    pid_t pid;
    do {
        pid = waitpid(-1, status, __WALL | flags);
    } while (pid < 0 && errno == EINTR);
    return pid;
}

int main(int argc, char **argv) {
    if (argc < 2 || prctl(PR_SET_CHILD_SUBREAPER, 1L, 0L, 0L, 0L) < 0)
        return RETIRE;

    pid_t agent = fork();
    if (agent < 0)
        return RETIRE;
    if (agent == 0) {
        argv[0] = "/usr/bin/setpriv";
        execv(argv[0], argv);
        _exit(127);
    }
    close(STDIN_FILENO);
    close(STDOUT_FILENO);
    close(STDERR_FILENO);

    // Reap adopted descendants throughout the step, even if they started
    // a separate session. The agent's status alone determines its result.
    int status;
    for (;;) {
        pid_t pid = reap(&status, 0);
        if (pid < 0)
            return RETIRE;
        if (pid == agent)
            break;
    }
    int result = WIFEXITED(status) && WEXITSTATUS(status) == 0 ? 0 : 1;

    // Give short-lived helpers one grace period. Only ECHILD proves that
    // this process has no remaining children. Never signal a sampled PID.
    const struct timespec grace = { .tv_nsec = 30000000L };
    int waited = 0;
    for (;;) {
        pid_t pid = reap(&status, WNOHANG);
        if (pid < 0)
            return errno == ECHILD ? result : RETIRE;
        if (pid == 0) {
            if (waited || nanosleep(&grace, NULL) < 0)
                return RETIRE;
            waited = 1;
        }
    }
}
