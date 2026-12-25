@echo off
setlocal
set SYNC_JAVA=java.exe
if defined JAVA_HOME set "SYNC_JAVA=%JAVA_HOME%\bin\java.exe"
"%SYNC_JAVA%" -classpath "%~dp0gradle\wrapper\gradle-wrapper.jar" org.gradle.wrapper.GradleWrapperMain %*
endlocal
