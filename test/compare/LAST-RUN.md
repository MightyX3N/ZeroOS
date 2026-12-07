# Last run

7 Dec 2026, ZeroOS 0.1.28, on a test machine with a pretend home network (real DHCP, UPnP and NAT-PMP router).

55 of 56 compose files came out the same as with plain `docker compose up -d`. The one other one couldn't be started by plain Docker either.

| Compose file | Result | With plain Docker | Differences |
|---|---|---|---|
| docker-sibling | same | 1/1 parts running |  |
| gmadmin | same | 1/1 parts running |  |
| openholybible | same | 3/3 parts running |  |
| settings-file | same | 1/1 parts running |  |
| casa-2fauth | same | 1/1 parts running |  |
| casa-adguardhome | same | 1/1 parts running |  |
| casa-albyhub | same | 1/1 parts running |  |
| casa-alist-sync | same | 1/1 parts running |  |
| casa-anythingllm | same | 1/1 parts running |  |
| casa-audiobookshelf | same | 1/1 parts running |  |
| casa-bazarr | same | 1/1 parts running |  |
| casa-bentopdf | same | 1/1 parts running |  |
| casa-calibre-web | same | 1/1 parts running |  |
| casa-chatbotui | same | 1/1 parts running |  |
| casa-clumoove | same | 5/5 parts running |  |
| casa-copyparty | same | 1/1 parts running |  |
| casa-databag | same | 1/1 parts running |  |
| casa-deepseekharness | same | 1/1 parts running |  |
| casa-dify | same | 10/10 parts running |  |
| casa-downtify | same | 1/1 parts running |  |
| casa-embystat | same | 1/1 parts running |  |
| casa-excalidraw | same | 1/1 parts running |  |
| casa-flaresolverr | same | 1/1 parts running |  |
| casa-freshrss | same | 1/1 parts running |  |
| casa-glances | same | 1/1 parts running |  |
| casa-grafana | same | 1/1 parts running |  |
| casa-hugo | same | 1/1 parts running |  |
| casa-jdownloader2 | same | 1/1 parts running |  |
| casa-jellyseerr | same | 1/1 parts running |  |
| casa-karakeep | same | 3/3 parts running |  |
| casa-komga | same | 1/1 parts running |  |
| casa-langflow | same | 2/2 parts running |  |
| casa-librechat | same | 5/5 parts running |  |
| casa-lidarr | same | 1/1 parts running |  |
| casa-lyrionmusicserver | same | 1/1 parts running |  |
| casa-maybe | same | 4/4 parts running |  |
| casa-memos | same | 1/1 parts running |  |
| casa-mongo | same | 1/1 parts running |  |
| casa-monica | same | 2/2 parts running |  |
| casa-myspeed | same | 1/1 parts running |  |
| casa-n8n | same | 1/1 parts running |  |
| casa-netdata | same | 1/1 parts running |  |
| casa-nextcloud | same | 1/1 parts running |  |
| casa-nzbget | same | 1/1 parts running |  |
| casa-ollama | same | 1/1 parts running |  |
| casa-openclaw | same | 1/2 parts running |  |
| casa-openlist | same | 1/1 parts running |  |
| casa-overseerr | same | 1/1 parts running |  |
| casa-peanut | same | 1/1 parts running |  |
| casa-photoprism | same | 1/1 parts running |  |
| casa-pinchflat | same | 1/1 parts running |  |
| casa-pocketbase | same | 1/1 parts running |  |
| casa-portainer | same | 1/1 parts running |  |
| casa-projectnomad | both failed | Docker couldn't start it either | Neither could start it on the test machine (Docker: "path / is mounted on / but it is not a shared or slave mount", a limit of the test machine). Which other parts had started before Docker gave up differed between the two runs. |
| casa-psitransfer | same | 1/1 parts running |  |
| casa-qui | same | 2/2 parts running |  |
