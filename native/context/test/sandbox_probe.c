/* Harmless fixture: it receives only a synthetic marker path and loopback port. */
#include <arpa/inet.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

int main(void) {
    unsigned port;
    char marker[4096];
    if (scanf("%u %4095s", &port, marker) != 2 || port == 0 || port > 65535) return 2;

    int f = open(marker, O_RDONLY);
    int host_file_denied = f < 0;
    if (f >= 0) close(f);

    int w = open("/nimmee-sandbox-write-probe", O_CREAT | O_WRONLY | O_EXCL, 0600);
    int root_write_denied = w < 0;
    if (w >= 0) close(w);

    int sock = socket(AF_INET, SOCK_STREAM, 0);
    int host_loopback_denied = 1;
    if (sock >= 0) {
        struct sockaddr_in target = {0};
        target.sin_family = AF_INET;
        target.sin_port = htons((unsigned short)port);
        target.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        host_loopback_denied = connect(sock, (struct sockaddr *)&target, sizeof(target)) != 0;
        close(sock);
    }
    printf("{\"hostFileDenied\":%s,\"rootWriteDenied\":%s,\"hostLoopbackDenied\":%s,\"ambientEnvDenied\":%s}\n",
           host_file_denied ? "true" : "false", root_write_denied ? "true" : "false",
           host_loopback_denied ? "true" : "false",
           getenv("NIMMEE_SANDBOX_SYNTHETIC_MARKER") == NULL ? "true" : "false");
    return 0;
}
