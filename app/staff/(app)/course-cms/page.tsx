import CourseCmsEditor from "@/features/course-cms/CourseCmsEditor";
import {courseCmsAccess} from "@/lib/course-cms/access";
import {redirect} from "next/navigation";
export const dynamic="force-dynamic";
export default async function CourseCmsPage(){
 if(!await courseCmsAccess())redirect("/staff/more");
 return <CourseCmsEditor/>;
}
