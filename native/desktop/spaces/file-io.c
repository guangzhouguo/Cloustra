#define _GNU_SOURCE
#define _DARWIN_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <stdint.h>
#ifndef __APPLE__
#include <sys/syscall.h>
#endif
#define BLOCK (1024*1024)
static void die(const char *message){fprintf(stderr,"%s (%d)\n",message,errno);exit(1);}
#ifdef __APPLE__
#define MTIM st_mtimespec
#define CTIM st_ctimespec
#else
#define MTIM st_mtim
#define CTIM st_ctim
#endif
static void source_stat(const struct stat *s){printf("{\"dev\":%llu,\"ino\":%llu,\"identity\":\"%llu:%llu\",\"size\":%lld,\"mtimeMs\":%.17g,\"ctimeMs\":%.17g}\n",(unsigned long long)s->st_dev,(unsigned long long)s->st_ino,(unsigned long long)s->st_dev,(unsigned long long)s->st_ino,(long long)s->st_size,s->MTIM.tv_sec*1000.0+s->MTIM.tv_nsec/1000000.0,s->CTIM.tv_sec*1000.0+s->CTIM.tv_nsec/1000000.0);}
static int part_ok(const char *s){return *s&&strcmp(s,".")&&strcmp(s,"..")&&!strchr(s,'/');}
static int directory(int parent,const char *part,int create){if(!part_ok(part))die("unsafe directory");if(create&&mkdirat(parent,part,0700)&&errno!=EEXIST)die("mkdir failed");int fd=openat(parent,part,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);if(fd<0)die("unsafe directory path");return fd;}
int main(int argc,char **argv){if(argc!=9&&argc!=12)die("invalid arguments");const char *action=argv[1],*root=argv[2],*relative=argv[3];if(root[0]!='/'||!relative[0]||relative[0]=='/'||strlen(root)>4096||strlen(relative)>240)die("unsafe path");uint64_t dev=strtoull(argv[4],NULL,10),ino=strtoull(argv[5],NULL,10);off_t offset=(off_t)strtoull(argv[6],NULL,10);size_t length=(size_t)strtoull(argv[7],NULL,10);int create=!strcmp(action,"directory")||!strcmp(action,"init")||!strcmp(action,"write")||!strcmp(action,"truncate");if(offset<0||offset>INT64_C(4294967296)||length>BLOCK)die("invalid range");
 int fd=open("/",O_RDONLY|O_DIRECTORY);if(fd<0)die("root open failed");char *absolute=strdup(root+1),*save=NULL,*part=strtok_r(absolute,"/",&save);while(part){int next=directory(fd,part,0);close(fd);fd=next;part=strtok_r(NULL,"/",&save);}free(absolute);struct stat st;if(fstat(fd,&st)||(uint64_t)st.st_dev!=dev||(uint64_t)st.st_ino!=ino)die("receive root changed");
 if(!strcmp(action,"finish")){if(argc!=12||!part_ok(relative)||!part_ok(argv[9]))die("invalid completion path");int source=openat(fd,relative,O_RDONLY|O_DIRECTORY|O_NOFOLLOW);struct stat src;if(source<0||fstat(source,&src)||(uint64_t)src.st_dev!=strtoull(argv[10],NULL,10)||(uint64_t)src.st_ino!=strtoull(argv[11],NULL,10))die("completion root changed");close(source);
#ifdef __APPLE__
 if(renameatx_np(fd,relative,fd,argv[9],RENAME_EXCL))die("atomic completion failed");
#else
 if(syscall(SYS_renameat2,fd,relative,fd,argv[9],1))die("atomic completion failed");
#endif
 if(fsync(fd))die("completion sync failed");close(fd);printf("{}\n");return 0;}
 char *path=strdup(relative),*cursor=path,*slash;while((slash=strchr(cursor,'/'))){*slash=0;int next=directory(fd,cursor,create);close(fd);fd=next;cursor=slash+1;}if(!part_ok(cursor))die("unsafe filename");if(!strcmp(action,"directory")){int out=directory(fd,cursor,1);close(out);close(fd);free(path);printf("{}\n");return 0;}int file=openat(fd,cursor,(create?O_RDWR|O_CREAT:O_RDONLY)|O_NOFOLLOW|O_NONBLOCK,0600);close(fd);free(path);if(file<0)die("unsafe file path");if(fstat(file,&st)||!S_ISREG(st.st_mode)||(create&&(st.st_nlink!=1||st.st_uid!=getuid())))die("unsafe file");
 unsigned char *buffer=malloc(BLOCK);if(!buffer)die("allocation failed");if(!strcmp(action,"source-stat")){source_stat(&st);}else if(!strcmp(action,"init")||!strcmp(action,"stat")){printf("{\"size\":%lld,\"identity\":\"%llu:%llu\"}\n",(long long)st.st_size,(unsigned long long)st.st_dev,(unsigned long long)st.st_ino);}else if(!strcmp(action,"truncate")){if(ftruncate(file,offset)||fsync(file))die("truncate failed");printf("{}\n");}else if(!strcmp(action,"write")){size_t got=0;while(got<length){ssize_t n=read(STDIN_FILENO,buffer+got,length-got);if(n<=0)die("incomplete input");got+=(size_t)n;}size_t written=0;while(written<length){ssize_t n=pwrite(file,buffer+written,length-written,offset+(off_t)written);if(n<=0)die("write failed");written+=(size_t)n;}if(fsync(file))die("sync failed");printf("{\"bytesWritten\":%zu}\n",written);}else if(!strcmp(action,"read")||!strcmp(action,"source-read")){ssize_t n=pread(file,buffer,length,offset);if(n<0)die("read failed");if(!strcmp(action,"source-read")){struct stat after;if(fstat(file,&after)||st.st_size!=after.st_size||st.MTIM.tv_sec!=after.MTIM.tv_sec||st.MTIM.tv_nsec!=after.MTIM.tv_nsec||st.CTIM.tv_sec!=after.CTIM.tv_sec||st.CTIM.tv_nsec!=after.CTIM.tv_nsec)die("source changed");source_stat(&st);fflush(stdout);}size_t sent=0;while(sent<(size_t)n){ssize_t count=write(STDOUT_FILENO,buffer+sent,(size_t)n-sent);if(count<=0)die("output failed");sent+=(size_t)count;}}else die("invalid action");free(buffer);close(file);return 0;}
